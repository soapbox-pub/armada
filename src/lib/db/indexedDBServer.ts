/**
 * The web's ArmadaDB server: {@link IndexedDBArmadaDB} behind `ArmadaDBPlugin`'s
 * surface, method for method with JSON-text payloads, as `electronMain.ts` serves
 * SQLite to the desktop renderer. Run in a dedicated worker (`armadaDb.worker.ts`)
 * so IndexedDB's request plumbing, index upkeep and structured clones stay off the
 * page's thread; the page reuses `NativeArmadaDB` unchanged.
 *
 * Must stay free of DOM and `window`: it runs where neither exists.
 */
import { IndexedDBArmadaDB } from "./IndexedDBArmadaDB";
import { tenantOptsFor } from "./termPolicies";

import type { NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";
import type { ArmadaKV, ArmadaKVListOptions, ArmadaKVSelector } from "./types";

/** One entry as it crosses: the value is stored JSON TEXT. */
interface WireKvEntry {
  key: string;
  value: string;
}

type WireKvOp =
  | { op: "get"; key: string }
  | { op: "set"; key: string; value: string }
  | { op: "delete"; key: string }
  | ({ op: "list" } & ArmadaKVSelector & ArmadaKVListOptions);

type WireKvResult = string | null | WireKvEntry[];

/** Page → worker: the databases to serve, once, then calls tagged for their reply. */
export type DbWorkerRequest =
  | { init: { name: string; fixedTenants: string[] } }
  | { id: number; op: string; payload?: Record<string, unknown> };

/** Worker → page: one call's answer, or the message of what it threw. */
export type DbWorkerResponse = { id: number; result: unknown } | { id: number; error: string };

export interface IndexedDBServer {
  /** Run one `ArmadaDBPlugin` method by name. @throws if `op` is unknown or it fails. */
  call(op: string, payload?: Record<string, unknown>): Promise<unknown>;
}

/** Re-serialize a KV value (lossless: it came from `JSON.stringify`); `undefined` is a miss. */
function toWire(value: unknown): string | null {
  const text = JSON.stringify(value);
  return text === undefined ? null : text;
}

async function kvList(kv: ArmadaKV, selector: ArmadaKVSelector, opts: ArmadaKVListOptions): Promise<WireKvEntry[]> {
  const entries = await kv.list<unknown>(selector, opts);
  return entries.map(({ key, value }) => ({ key, value: toWire(value) ?? "null" }));
}

/**
 * Close and delete every database `db` owns. Firefox lacks
 * `indexedDB.databases()`, so the durable tenant registry is primary.
 */
export async function deleteIndexedDBArmadaDB(db: IndexedDBArmadaDB, name: string, fixedTenants: readonly string[]): Promise<void> {
  const tenantIds = await db.tenantIds().catch(() => [] as string[]);
  await db.close().catch(() => undefined);
  const names = new Set<string>([
    `${name}:kv`,
    ...[...tenantIds, ...fixedTenants].map((id) => IndexedDBArmadaDB.databaseName(name, id)),
  ]);
  try {
    if (typeof indexedDB.databases === "function") {
      for (const { name: found } of await indexedDB.databases()) {
        if (found?.startsWith(`${name}:`)) names.add(found);
      }
    }
  } catch {
    // best-effort; the registry is the primary source
  }
  await Promise.all(
    [...names].map((dbName) =>
      new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(dbName);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      })
    ),
  );
}

/** Serve the IndexedDB databases prefixed `name`; `wipe` deletes them and starts afresh. */
export function openIndexedDBServer(name: string, fixedTenants: readonly string[]): IndexedDBServer {
  let db = new IndexedDBArmadaDB(name);

  /** A tenant's store with its derived-term policy: functions can't cross to here. */
  const storeFor = (id: string) => db.tenant(id, tenantOptsFor(id));

  /**
   * Issued together, in order, so the KV runs the burst as ONE transaction (its
   * requests execute in order, keeping read-your-writes). Awaiting each op gave
   * every op a transaction and a task hop of its own.
   */
  async function kvOps(ops: WireKvOp[]): Promise<WireKvResult[]> {
    const kv = db.kv;
    return await Promise.all(ops.map((op): Promise<WireKvResult> => {
      if (op.op === "get") return kv.get<unknown>(op.key).then((value) => (value === undefined ? null : toWire(value)));
      if (op.op === "set") return kv.set(op.key, JSON.parse(op.value) as unknown).then(() => null);
      if (op.op === "delete") return kv.delete(op.key).then(() => null);
      const { op: _op, limit, reverse, ...selector } = op;
      return kvList(kv, selector, { limit, reverse });
    }));
  }

  const handlers: Record<string, (payload: Record<string, unknown>) => Promise<unknown>> = {
    async query({ tenant, filters }) {
      const rumors = await storeFor(String(tenant)).query(JSON.parse(String(filters)) as NostrFilter[]);
      return { rumors: JSON.stringify(rumors) };
    },

    async event({ tenant, rumors }) {
      const store = storeFor(String(tenant));
      const batch = JSON.parse(String(rumors)) as NostrRumor[];
      // No awaits in between, so the store coalesces the batch into one flush.
      await Promise.all(batch.map((rumor) => store.event(rumor)));
    },

    async count({ tenant, filters }) {
      return await storeFor(String(tenant)).count(JSON.parse(String(filters)) as NostrFilter[]);
    },

    async remove({ tenant, filters }) {
      await storeFor(String(tenant)).remove(JSON.parse(String(filters)) as NostrFilter[]);
    },

    async tenants() {
      return { tenants: JSON.stringify(await db.tenantIds()) };
    },

    async kvGet({ key }) {
      const value = await db.kv.get<unknown>(String(key));
      // Absent (not null) when unset: null is a legitimate stored value.
      const text = value === undefined ? null : toWire(value);
      return text === null ? {} : { value: text };
    },

    async kvSet({ key, value }) {
      await db.kv.set(String(key), JSON.parse(String(value)) as unknown);
    },

    async kvDelete({ key }) {
      await db.kv.delete(String(key));
    },

    async kvList({ prefix, start, end, limit, reverse }) {
      const selector: ArmadaKVSelector = {};
      if (typeof prefix === "string") selector.prefix = prefix;
      if (typeof start === "string") selector.start = start;
      if (typeof end === "string") selector.end = end;
      const opts: ArmadaKVListOptions = {};
      if (typeof limit === "number") opts.limit = limit;
      if (typeof reverse === "boolean") opts.reverse = reverse;
      return { entries: JSON.stringify(await kvList(db.kv, selector, opts)) };
    },

    async kvOps({ ops }) {
      return { results: JSON.stringify(await kvOps(JSON.parse(String(ops)) as WireKvOp[])) };
    },

    /** The logout purge: every database deleted, the next call opening fresh ones. */
    async wipe() {
      await deleteIndexedDBArmadaDB(db, name, fixedTenants);
      db = new IndexedDBArmadaDB(name);
    },

    async forget({ ids }) {
      await db.forget(JSON.parse(String(ids)) as string[]);
    },

    async usage() {
      return { usage: JSON.stringify(await db.usage()) };
    },
  };

  /**
   * A wipe in progress: calls wait it out, since a connection one opened meanwhile
   * would hold the delete blocked for as long as it stays open.
   */
  let wiping: Promise<void> | null = null;

  return {
    async call(op, payload = {}) {
      const handler = handlers[op];
      if (!handler) throw new Error(`Unknown ArmadaDB operation: ${op}`);
      while (wiping) await wiping;
      if (op !== "wipe") return (await handler(payload)) ?? null;
      const run = handler(payload).then(() => undefined);
      wiping = run.catch(() => undefined).finally(() => {
        wiping = null;
      });
      await run;
      return null;
    },
  };
}
