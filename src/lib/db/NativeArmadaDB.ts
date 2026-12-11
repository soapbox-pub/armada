/**
 * The {@link ArmadaDB} adapter for platforms whose SQLite store lives outside
 * the web layer — a transport only; planning, NIP-09 and supersession happen on
 * the other side:
 *  - Android: Capacitor plugin → Kotlin (`buzz.armada.app.db.SqliteArmadaDb`),
 *    the same file the notification service writes into.
 *  - iOS: Capacitor plugin → Swift (`ios/ArmadaDB`), file in the App Group container.
 *  - Desktop: Electron IPC → `SqliteArmadaDB` on `node:sqlite` (`ElectronArmadaDB.ts`).
 * One shared class so the batching/ordering is written once.
 *
 * Everything crosses as JSON text: Capacitor can't tell integer from float
 * `kind`, and one string is far cheaper than thousands of marshalled objects.
 * Writes are coalesced per tenant into one crossing and one transaction.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";

import { perfCount, perfKvRead, perfKvWrite, perfMark, perfTime } from "@/lib/perf";

import type { NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";
import type {
  ArmadaDB,
  ArmadaDBUsage,
  ArmadaKV,
  ArmadaKVEntry,
  ArmadaKVListOptions,
  ArmadaKVSelector,
  NRumorStore,
} from "./types";

import { matchesKvRange, resolveKvRange, tenantClass, type KvRange } from "./types";
import { WrittenIds } from "./writtenIds";

/** The native surface, as `ArmadaDbPlugin.kt` exposes it. */
export interface ArmadaDBPlugin {
  /**
   * Rumors matching any filter, newest-first, as a JSON array string. With
   * `maxChars`, `overflow` instead once the rows read reach it (older desktop
   * shells ignore it and answer whole).
   */
  query(options: { tenant: string; filters: string; maxChars?: number }): Promise<{ rumors?: string; overflow?: boolean }>;
  /**
   * One filter's next `limit` rows in the store's own order, below the `before`
   * cursor, and the `next` one to resume from, absent at the end. A page also
   * ends at the row that reaches `maxChars`. Cursors are decimal text. Absent
   * from desktop shells that predate it.
   */
  queryPage?(options: { tenant: string; filter: string; before?: string; maxChars?: number }): Promise<{ rumors: string; next?: string }>;
  /** Store a JSON array of rumors in one transaction. */
  event(options: { tenant: string; rumors: string }): Promise<void>;
  count(options: { tenant: string; filters: string }): Promise<{ count: number; approximate: boolean }>;
  remove(options: { tenant: string; filters: string }): Promise<void>;
  /** Every tenant ever written to, as a JSON array string. */
  tenants(): Promise<{ tenants: string }>;
  /** The stored JSON text for a key; `value` is absent when unset. */
  kvGet(options: { key: string }): Promise<{ value?: string }>;
  kvSet(options: { key: string; value: string }): Promise<void>;
  kvDelete(options: { key: string }): Promise<void>;
  /**
   * Entries as a JSON array of `{ key, value }`, `value` being the stored JSON
   * TEXT (only this side parses, so number spelling can't change).
   */
  kvList(
    options: { prefix?: string; start?: string; end?: string; limit?: number; reverse?: boolean },
  ): Promise<{ entries: string }>;
  /**
   * A KV burst as ONE crossing: JSON array of `{ op, ... }` run in order in one
   * native transaction; `results` aligned with `ops` (text|null for get, null
   * for set/delete, `{ key, value }[]` for list).
   */
  kvOps(options: { ops: string }): Promise<{ results: string }>;
  /** Empty every table (logout purge). The file and its schema survive. */
  wipe(): Promise<void>;
  /** `ArmadaDB.forget`: `ids` is a JSON array string. */
  forget(options: { ids: string }): Promise<void>;
  /** `ArmadaDB.usage` as JSON text. Absent from builds that predate it. */
  usage?(): Promise<{ usage: string }>;
}

let bridge: ArmadaDBPlugin | undefined;

/** The plugin handle, registered lazily: `registerPlugin` throws on a second call (test module resets). */
function ArmadaDBBridge(): ArmadaDBPlugin {
  return (bridge ??= registerPlugin<ArmadaDBPlugin>("ArmadaDB"));
}

/** The platforms that ship a native ArmadaDB implementation. */
const NATIVE_DB_PLATFORMS = new Set(["android", "ios"]);

/**
 * Whether the native store is present. Gate on implementing platforms, never
 * `isNativePlatform()` (AGENTS.md); the plugin check covers build skew (falls
 * back to IndexedDB instead of rejecting every read).
 */
export function hasNativeArmadaDB(): boolean {
  return NATIVE_DB_PLATFORMS.has(Capacitor.getPlatform()) &&
    Capacitor.isPluginAvailable("ArmadaDB");
}

export class NativeArmadaDB implements ArmadaDB {
  private readonly stores = new Map<string, NativeRumorStore>();
  private readonly bridge: ArmadaDBPlugin;
  private readonly pagedReads: boolean;
  readonly kv: ArmadaKV;

  /**
   * @param bridge Transport to the native store; defaults to the Capacitor
   * plugin. Electron passes its IPC bridge (see `ElectronArmadaDB.ts`), the web
   * its worker's (`WorkerArmadaDB.ts`).
   * @param opts.pagedReads Bound each answer to {@link READ_PAGE} rows and
   * {@link READ_CHARS} (default); off for a transport with no native heap to spare.
   */
  constructor(bridge?: ArmadaDBPlugin, opts: { pagedReads?: boolean } = {}) {
    this.bridge = bridge ?? ArmadaDBBridge();
    this.pagedReads = opts.pagedReads ?? true;
    this.kv = new NativeKV(this.bridge);
  }

  tenant(id: string): NRumorStore {
    let store = this.stores.get(id);
    if (!store) {
      perfMark("db.tenant open", id);
      store = new NativeRumorStore(id, this.bridge, this.pagedReads);
      this.stores.set(id, store);
    }
    return store;
  }

  /** Every tenant the native store has ever been written to. */
  async tenantIds(): Promise<string[]> {
    const { tenants } = await this.bridge.tenants();
    return JSON.parse(tenants) as string[];
  }

  /** A write still queued here crosses after this and is refused natively. */
  async forget(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await perfTime("db.forget", () => this.bridge.forget({ ids: JSON.stringify([...ids]) }));
  }

  /** A native build without `usage` still answers with row counts. */
  async usage(): Promise<ArmadaDBUsage> {
    try {
      const reply = await this.bridge.usage?.();
      if (reply) return JSON.parse(reply.usage) as ArmadaDBUsage;
    } catch { /* an older build: count instead */ }
    const ids = await this.tenantIds();
    const counts = await Promise.all(ids.map((id) => this.bridge.count({ tenant: id, filters: "[{}]" }).then(({ count }) => count, () => 0)));
    return { tenants: ids.map((id, i) => ({ id, rumors: counts[i] })).filter((t) => t.rumors > 0) };
  }

  /** Empty every table. Unlike the IndexedDB purge this keeps the connection. */
  async wipe(): Promise<void> {
    await this.bridge.wipe();
    // Each store remembers the ids it wrote, which a wiped store no longer holds.
    this.stores.clear();
  }

  /** Nothing to close: the native store owns the connection, for the service too. */
  close(): Promise<void> {
    return Promise.resolve();
  }

  [Symbol.toStringTag] = "NativeArmadaDB";
}

/**
 * Most rows one read asks the native store for. The answer crosses as ONE
 * string that the native side builds, copies and escapes whole, so an
 * unlimited read of a large tenant exhausts a phone's Java heap.
 */
export const READ_PAGE = 2000;

/**
 * Most an answer carries, in chars of stored content and tags (the engines'
 * `rowChars`): rows near NIP-44's 64 KB made a page of {@link READ_PAGE} too
 * big for a phone's Java heap to build. A page stops here; a read that would
 * pass it reports an overflow and is re-read a page at a time.
 */
export const READ_CHARS = 4_000_000;

/**
 * Whether a filter could answer more than {@link READ_PAGE} rows and can be
 * walked by `until`. Not `ids` (bounded by its list) nor a `distinct:` read,
 * whose one-per-group collapse would repeat groups across pages.
 */
function needsPaging(filter: NostrFilter): boolean {
  if (filter.limit !== undefined && filter.limit <= READ_PAGE) return false;
  return canPage(filter);
}

/** Whether a filter can be walked a page at a time at all. */
function canPage(filter: NostrFilter): boolean {
  if (filter.ids !== undefined) return false;
  return !(typeof filter.search === "string" && /(^|\s)distinct:/.test(filter.search));
}

/** The engines' order: newest first, then id ascending. */
function newestFirst(a: NostrRumor, b: NostrRumor): number {
  if (a.created_at !== b.created_at) return b.created_at - a.created_at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A rumor queued for the next batched write, with its caller's settlers. */
interface PendingWrite {
  rumor: NostrRumor;
  resolve(): void;
  reject(error: unknown): void;
}

class NativeRumorStore implements NRumorStore {
  private pending: PendingWrite[] = [];
  /**
   * A drain is in flight. Only ONE ever is: writes arriving meanwhile join
   * {@link pending} for its next lap. Per-write crossings would each take the
   * single plugin thread and native lock, starving reads during ingest storms.
   */
  private draining = false;
  /**
   * Settles once the NEWEST batch (queued, else in flight) has crossed; laps are
   * sequential, so every earlier write committed too. Deliberately not "drain
   * idle", which never happens under steady ingest.
   */
  private tail: Promise<void> = Promise.resolve();
  /** Settles {@link tail} for the batch currently queued; null when none is. */
  private settleQueued: (() => void) | null = null;

  /** Profiler label — the tenant's class, see {@link tenantClass}. */
  private readonly label: string;
  /** Ids already committed, so the relay cache's re-writes cost nothing. */
  private readonly written = new WrittenIds();
  /** The bridge refused `queryPage`: an older desktop shell. */
  private noQueryPage = false;

  constructor(private readonly id: string, private readonly bridge: ArmadaDBPlugin, private readonly pagedReads = true) {
    this.label = tenantClass(id);
  }

  async query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrRumor[]> {
    // Read-your-writes: commit writes queued before this read.
    await this.settleWrites(opts?.signal);
    const signal = opts?.signal;
    const paged = this.pagedReads ? filters.filter(needsPaging) : [];
    const direct = this.pagedReads ? filters.filter((f) => !needsPaging(f)) : filters;
    const byId = new Map<string, NostrRumor>();
    if (direct.length > 0) {
      const rows = await this.readWithin(direct, signal);
      if (rows && paged.length === 0) return rows;
      if (rows) for (const row of rows) byId.set(row.id, row);
      else {
        // Too big for one answer: each filter on its own, in pieces where it can be.
        for (const filter of direct) {
          if (canPage(filter)) paged.push(filter);
          else for (const row of await this.readWhole(filter, signal)) byId.set(row.id, row);
        }
      }
    }
    for (const filter of paged) {
      for (const row of await this.readPaged(filter, signal)) byId.set(row.id, row);
    }
    return [...byId.values()].sort(newestFirst);
  }

  /** One crossing within {@link READ_CHARS}; null when the answer would pass it. */
  private async readWithin(filters: NostrFilter[], signal?: AbortSignal): Promise<NostrRumor[] | null> {
    signal?.throwIfAborted();
    const answer = await perfTime(`db.query ${this.label}`, () =>
      this.bridge.query({ tenant: this.id, filters: JSON.stringify(filters), maxChars: READ_CHARS }),
    );
    signal?.throwIfAborted();
    if (answer.overflow) return null;
    return this.parse(answer.rumors ?? "[]");
  }

  /**
   * A filter no cursor can page: `ids` halved until each half fits (one id is
   * read whole), and a `distinct:` read, whose answer is one row per group, whole.
   */
  private async readWhole(filter: NostrFilter, signal?: AbortSignal): Promise<NostrRumor[]> {
    if (filter.ids === undefined || filter.ids.length <= 1) return this.read([filter], signal);
    const half = Math.ceil(filter.ids.length / 2);
    const byId = new Map<string, NostrRumor>();
    for (const ids of [filter.ids.slice(0, half), filter.ids.slice(half)]) {
      const part = { ...filter, ids };
      // Each half keeps the limit: the newest `limit` of the whole are among theirs.
      for (const row of await this.readWithin([part], signal) ?? await this.readWhole(part, signal)) byId.set(row.id, row);
    }
    const rows = [...byId.values()].sort(newestFirst);
    return filter.limit !== undefined && filter.limit < rows.length ? rows.slice(0, filter.limit) : rows;
  }

  /** One crossing. */
  private async read(filters: NostrFilter[], signal?: AbortSignal): Promise<NostrRumor[]> {
    signal?.throwIfAborted();
    // Bridge calls serialize on the plugin thread and native lock (shared with
    // the service), so call count matters as much as total time.
    const { rumors } = await perfTime(`db.query ${this.label}`, () =>
      this.bridge.query({ tenant: this.id, filters: JSON.stringify(filters) }),
    );
    signal?.throwIfAborted();
    return this.parse(rumors ?? "[]");
  }

  private parse(rumors: string): Promise<NostrRumor[]> {
    return perfTime(
      `db.parse ${this.label}`,
      async () => JSON.parse(rumors) as NostrRumor[],
      (rows) => rows.length,
    );
  }

  /** One filter in crossings of at most {@link READ_PAGE} rows. */
  private async readPaged(filter: NostrFilter, signal?: AbortSignal): Promise<NostrRumor[]> {
    if (this.bridge.queryPage && !this.noQueryPage) {
      let crossed = false;
      try {
        return await this.readBySeq(filter, () => (crossed = true), signal);
      } catch (error) {
        // A shell without `queryPage` refuses the first crossing; anything else is the read's own failure.
        if (crossed || signal?.aborted) throw error;
        this.noQueryPage = true;
      }
    }
    return this.readByDate(filter, signal);
  }

  /** Paged by the store's own cursor, so a second holding any number of rows is still read a page at a time. */
  private async readBySeq(filter: NostrFilter, crossed: () => void, signal?: AbortSignal): Promise<NostrRumor[]> {
    const want = filter.limit ?? Infinity;
    const rows: NostrRumor[] = [];
    let before: string | undefined;
    do {
      signal?.throwIfAborted();
      const limit = Math.min(READ_PAGE, want - rows.length);
      const page = await perfTime(`db.queryPage ${this.label}`, () =>
        this.bridge.queryPage!({
          tenant: this.id,
          filter: JSON.stringify({ ...filter, limit }),
          maxChars: READ_CHARS,
          ...(before !== undefined && { before }),
        }),
      );
      crossed();
      signal?.throwIfAborted();
      rows.push(...(JSON.parse(page.rumors) as NostrRumor[]));
      before = page.next;
    } while (before !== undefined && rows.length < want);
    return rows.sort(newestFirst);
  }

  /**
   * For a desktop shell without `queryPage`: walks back by `until`, re-reading
   * the boundary second (deduped) so no row at it is skipped, and reading a
   * second holding a full page on its own whole.
   */
  private async readByDate(filter: NostrFilter, signal?: AbortSignal): Promise<NostrRumor[]> {
    const want = filter.limit ?? Infinity;
    const { limit: _limit, ...unlimited } = filter;
    const byId = new Map<string, NostrRumor>();
    let until = filter.until;
    while (byId.size < want) {
      const page = await this.read([{ ...unlimited, limit: READ_PAGE, ...(until !== undefined && { until }) }], signal);
      for (const row of page) byId.set(row.id, row);
      if (page.length < READ_PAGE) break;
      const oldest = page[page.length - 1].created_at;
      if (page[0].created_at === oldest) {
        for (const row of await this.read([{ ...unlimited, since: oldest, until: oldest }], signal)) byId.set(row.id, row);
        until = oldest - 1;
      } else {
        until = oldest;
      }
      if (filter.since !== undefined && until < filter.since) break;
    }
    const rows = [...byId.values()].sort(newestFirst);
    return want < rows.length ? rows.slice(0, want) : rows;
  }

  event(event: NostrRumor): Promise<void> {
    // See `writtenIds.ts`: re-writes store nothing new, and skipping one saves a
    // bridge hop and a native lock turn.
    if (this.written.has(event.id)) {
      perfCount(`db.write ${this.label} (skipped)`, 0, 1, "events");
      return Promise.resolve();
    }
    // Strip `sig` to keep the bridge payload small.
    const { sig: _sig, ...rumor } = event as NostrRumor & { sig?: string };

    return new Promise<void>((resolve, reject) => {
      this.pending.push({ rumor, resolve, reject });
      // First write into an empty queue opens a new batch for readers to wait on.
      if (this.settleQueued === null) {
        this.tail = new Promise<void>((settle) => (this.settleQueued = settle));
      }
      this.scheduleFlush();
    });
  }

  async count(
    filters: NostrFilter[],
    opts?: { signal?: AbortSignal },
  ): Promise<{ count: number; approximate: boolean }> {
    await this.settleWrites(opts?.signal);
    const result = await perfTime(`db.count ${this.label}`, () =>
      this.bridge.count({ tenant: this.id, filters: JSON.stringify(filters) }),
    );
    return { count: result.count, approximate: result.approximate ?? false };
  }

  async remove(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<void> {
    // Commit queued writes first so the remove is ordered after them.
    await this.settleWrites(opts?.signal);
    // A removed event must be storable again.
    this.written.forget();
    await perfTime(`db.remove ${this.label}`, () =>
      this.bridge.remove({ tenant: this.id, filters: JSON.stringify(filters) }),
    );
  }

  private scheduleFlush(): void {
    // A running drain picks `pending` up on its next lap.
    if (this.draining) return;
    this.draining = true;
    queueMicrotask(() => void this.drain());
  }

  /**
   * Wait until writes queued before this call have crossed (at most in-flight
   * plus queued). Honours `signal` so abandoned reads don't wait on the stream.
   */
  private settleWrites(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!this.draining) return Promise.resolve();
    if (!signal) return this.tail;
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      void this.tail.then(() => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(signal.reason);
        else resolve();
      });
    });
  }

  /** Drain {@link pending}, one crossing (one transaction) per lap, until empty. */
  private async drain(): Promise<void> {
    try {
      while (this.pending.length > 0) {
        const writes = this.pending;
        const settle = this.settleQueued;
        this.pending = [];
        this.settleQueued = null;

        try {
          await perfTime(
            `db.write ${this.label}`,
            () =>
              this.bridge.event({
                tenant: this.id,
                rumors: JSON.stringify(writes.map((write) => write.rumor)),
              }),
            () => writes.length,
          );
        } catch (error) {
          for (const write of writes) write.reject(error);
          // Release waiting readers either way.
          settle?.();
          continue;
        }

        // Settled after the native commit, so resolved means durable.
        for (const write of writes) {
          this.written.add(write.rumor.id);
          write.resolve();
        }
        settle?.();
      }
    } finally {
      // If a lap escaped with a throw, reschedule anything queued meanwhile.
      this.draining = false;
      if (this.pending.length > 0) this.scheduleFlush();
    }
  }

  [Symbol.toStringTag] = "NativeRumorStore";
}

export type PendingKvOp =
  | { op: "get"; key: string; resolve: (value: unknown) => void; urgent?: boolean }
  | { op: "set"; key: string; value: string; resolve: () => void; reject: (error: unknown) => void }
  | { op: "delete"; key: string; resolve: () => void; reject: (error: unknown) => void }
  | {
    op: "list";
    prefix?: string;
    start?: string;
    end?: string;
    limit?: number;
    reverse?: boolean;
    resolve: (entries: ArmadaKVEntry<unknown>[]) => void;
  };

/** A stored value that no longer parses is a miss, so one corrupt row can't fail its batch. */
function parseStored(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** Entries one `list` crossing returns; a longer scan pages. */
export const KV_LIST_PAGE = 128;
/** Distinct ops one `kvOps` crossing carries; repeated reads of a key don't count. */
export const KV_CROSSING_OPS = 64;
/** Value chars one crossing writes before the rest waits for the next. */
export const KV_CROSSING_CHARS = 1 << 20;
/**
 * Reads of values known to run to megabytes (a community's control snapshot) one
 * crossing carries. The native side serves one call at a time, so a crossing
 * holding every community's snapshot (8 MB at a cold start) held every query
 * behind it for seconds.
 */
export const KV_CROSSING_HEAVY_READS = 2;
const HEAVY_KEYS = ["folded:concord2-fold:", "folded:concord2-list:"];
const isHeavyRead = (op: PendingKvOp) =>
  op.op === "get" && !op.urgent && HEAVY_KEYS.some((prefix) => op.key.startsWith(prefix));

/**
 * What the ops held for a later crossing touch, so whether running an op before them
 * could change an outcome is a lookup. Compared with each held op instead, a queue of
 * tens of thousands cost seconds of this thread per crossing.
 */
class HeldKvOps {
  private readonly reads = new Set<string>();
  private readonly writes = new Set<string>();
  private readonly lists: KvRange[] = [];

  add(op: PendingKvOp): void {
    if (op.op === "get") this.reads.add(op.key);
    else if (op.op === "list") this.lists.push(resolveKvRange(op));
    else this.writes.add(op.key);
  }

  writesKey(key: string): boolean {
    return this.writes.has(key);
  }

  conflicts(op: PendingKvOp): boolean {
    if (op.op === "get") return this.writes.has(op.key);
    if (op.op !== "list") return this.writes.has(op.key) || this.reads.has(op.key) || this.lists.some((range) => matchesKvRange(op.key, range));
    if (this.writes.size === 0) return false;
    const range = resolveKvRange(op);
    for (const key of this.writes) if (matchesKvRange(key, range)) return true;
    return false;
  }
}

/**
 * Split the queue into the next crossing and what waits for a later one. Every
 * result is copied several times on the native heap on its way back (escaped into
 * the plugin's result and again into Capacitor's envelope), so an unbounded boot
 * burst is a heap spike there. Small ops ride past heavy reads held for a later
 * crossing, so a timeline's reads don't queue behind every community's snapshot,
 * unless they touch what a held op touches: those keep their order behind it.
 */
export function takeKvCrossing(ops: readonly PendingKvOp[]): { take: PendingKvOp[]; rest: PendingKvOp[] } {
  const take: PendingKvOp[] = [];
  const rest: PendingKvOp[] = [];
  const read = new Set<string>();
  let distinct = 0;
  let chars = 0;
  let heavy = 0;
  const held = new HeldKvOps();
  const hold = (op: PendingKvOp) => {
    rest.push(op);
    held.add(op);
  };
  let full = false;
  for (const op of ops) {
    // A repeated read shares the earlier one's answer, unless a held write sits between them.
    const repeat = op.op === "get" && read.has(op.key) && !held.writesKey(op.key);
    if (!full && !repeat && take.length > 0 && (distinct >= KV_CROSSING_OPS || chars >= KV_CROSSING_CHARS)) full = true;
    const weighs = !repeat && isHeavyRead(op);
    // Past a full crossing only a repeat is taken, so nothing else there is checked against the held ops.
    if (!repeat && (full || (weighs && heavy >= KV_CROSSING_HEAVY_READS && take.length > 0) || held.conflicts(op))) {
      hold(op);
      continue;
    }
    take.push(op);
    if (weighs) heavy++;
    if (op.op === "get") read.add(op.key);
    else if (op.op === "set" || op.op === "delete") read.delete(op.key);
    if (!repeat) distinct++;
    if (op.op === "set") chars += op.value.length;
  }
  return { take, rest };
}

/**
 * KV carried as JSON text, coalesced into ordered `kvOps` crossings per
 * burst: per-op calls would each pay a plugin-thread hop and native lock turn, and
 * Capacitor doesn't guarantee call order across its thread pool.
 */
class NativeKV implements ArmadaKV {
  private pendingOps: PendingKvOp[] = [];
  /** A drain is in flight; see {@link NativeRumorStore}. Gets/lists share the ordered queue. */
  private draining = false;

  constructor(private readonly bridge: ArmadaDBPlugin) {}

  private schedule(): void {
    if (this.draining) return;
    this.draining = true;
    queueMicrotask(() => void this.drain());
  }

  /** Drain {@link pendingOps} to the bridge, one crossing per lap, until empty. */
  private async drain(): Promise<void> {
    try {
      while (this.pendingOps.length > 0) {
        const { take, rest } = takeKvCrossing(this.pendingOps);
        this.pendingOps = rest;
        await this.crossing(take);
      }
    } finally {
      // As in `NativeRumorStore.drain`.
      this.draining = false;
      if (this.pendingOps.length > 0) this.schedule();
    }
  }

  /** One `kvOps` crossing for a burst, settling each op against its result. */
  private async crossing(ops: PendingKvOp[]): Promise<void> {
    let results: Array<string | null | Array<{ key: string; value: string }>>;
    // A key read more than once in a burst crosses once: boot mounts dozens of
    // readers of the same fold at once, and each copy is re-serialized on the
    // way back (measured: one 107 KB fold sent 28 times in a single crossing).
    // A write to the key ends the sharing, so later reads still see it.
    const wire: object[] = [];
    const slot: number[] = [];
    const readAt = new Map<string, number>();
    for (const op of ops) {
      if (op.op === "get") {
        const shared = readAt.get(op.key);
        if (shared !== undefined) {
          slot.push(shared);
          continue;
        }
        readAt.set(op.key, wire.length);
        slot.push(wire.length);
        wire.push({ op: op.op, key: op.key });
        continue;
      }
      slot.push(wire.length);
      if (op.op === "delete") {
        readAt.delete(op.key);
        wire.push({ op: op.op, key: op.key });
      } else if (op.op === "set") {
        readAt.delete(op.key);
        wire.push({ op: op.op, key: op.key, value: op.value });
      } else {
        const { resolve: _resolve, ...listOp } = op;
        wire.push(listOp);
      }
    }
    try {
      const response = await perfTime(
        "kv.ops",
        () => this.bridge.kvOps({ ops: JSON.stringify(wire) }),
        () => wire.length,
        "ops",
      );
      results = JSON.parse(response.results) as typeof results;
    } catch (error) {
      // Failed reads are misses; failed writes reject.
      for (const op of ops) {
        if (op.op === "get") op.resolve(undefined);
        else if (op.op === "list") op.resolve([]);
        else op.reject(error);
      }
      return;
    }

    for (const [i, op] of ops.entries()) {
      if (op.op === "get") {
        const value = results[slot[i]!];
        if (import.meta.env.VITE_PROFILE === "1") perfKvRead("get", op.key, typeof value === "string" ? value.length : 0, "chars");
        op.resolve(typeof value === "string" ? parseStored(value) : undefined);
      } else if (op.op === "list") {
        const result = results[slot[i]!];
        const entries = Array.isArray(result) ? (result as Array<{ key: string; value: string }>) : [];
        if (import.meta.env.VITE_PROFILE === "1") perfKvRead("list", op.prefix ?? op.start ?? "", entries.length, "entries");
        op.resolve(entries.map(({ key, value }) => ({ key, value: parseStored(value) })));
      } else {
        op.resolve();
      }
    }
  }

  /** Keys hinted before their read was queued; consumed by it. A handful at a time: one per open community. */
  private urgentKeys = new Set<string>();

  prioritize(key: string): void {
    let queued = false;
    for (const op of this.pendingOps) {
      if (op.op === "get" && op.key === key) {
        op.urgent = true;
        queued = true;
      }
    }
    if (queued) return;
    if (this.urgentKeys.size >= 16) this.urgentKeys.clear();
    this.urgentKeys.add(key);
  }

  get<T>(key: string): Promise<T | undefined> {
    return perfTime("kv.get", () =>
      new Promise<T | undefined>((resolve) => {
        const urgent = this.urgentKeys.delete(key);
        this.pendingOps.push({ op: "get", key, resolve: resolve as (value: unknown) => void, ...(urgent ? { urgent } : {}) });
        this.schedule();
      }));
  }

  set<T>(key: string, value: T): Promise<void> {
    if (import.meta.env.VITE_PROFILE === "1") perfKvWrite(key, value);
    return perfTime("kv.set", () =>
      new Promise<void>((resolve, reject) => {
        // Values without a JSON form are normalized to null, like the other adapters.
        this.pendingOps.push({ op: "set", key, value: JSON.stringify(value) ?? "null", resolve, reject });
        this.schedule();
      }));
  }

  delete(key: string): Promise<void> {
    return perfTime("kv.delete", () =>
      new Promise<void>((resolve, reject) => {
        this.pendingOps.push({ op: "delete", key, resolve, reject });
        this.schedule();
      }));
  }

  async list<T>(
    selector: ArmadaKVSelector = {},
    opts: ArmadaKVListOptions = {},
  ): Promise<ArmadaKVEntry<T>[]> {
    // Resolved natively (Kotlin `KvRange`); resolved here only so an invalid
    // selector throws the same TypeError on every platform.
    const range = resolveKvRange(selector);
    if (range.empty) return [];
    if (opts.limit !== undefined && opts.limit <= KV_LIST_PAGE) return this.listPage<T>(selector, opts);
    // A prefix whose upper bound can't be spelled leaves the range unbounded above and
    // the prefix to filter natively; explicit bounds can't say that, so it crosses whole.
    if (range.prefix && range.upper === undefined) return this.listPage<T>(selector, opts);

    // A page per crossing: the plugin builds each answer as one string, and a whole
    // prefix of large values (the decrypt cache) ran it out of heap. Each next page
    // starts past the last key in the direction of the scan.
    const out: ArmadaKVEntry<T>[] = [];
    let lower = range.lower;
    let upper = range.upper;
    for (;;) {
      const want = opts.limit === undefined ? KV_LIST_PAGE : Math.min(KV_LIST_PAGE, opts.limit - out.length);
      const page = await this.listPage<T>(
        { ...(lower !== undefined ? { start: lower } : {}), ...(upper !== undefined ? { end: upper } : {}) },
        { limit: want, ...(opts.reverse ? { reverse: true } : {}) },
      );
      out.push(...page);
      if (page.length < want || (opts.limit !== undefined && out.length >= opts.limit)) return out;
      const last = page[page.length - 1]!.key;
      if (opts.reverse) upper = last;
      else lower = `${last}\u0000`;
    }
  }

  /** One `list` op in the ordered queue: one crossing. */
  private listPage<T>(selector: ArmadaKVSelector, opts: ArmadaKVListOptions): Promise<ArmadaKVEntry<T>[]> {
    return perfTime(
      "kv.list",
      () =>
        new Promise<ArmadaKVEntry<T>[]>((resolve) => {
          this.pendingOps.push({
            op: "list",
            ...selector,
            ...opts,
            resolve: resolve as (entries: ArmadaKVEntry<unknown>[]) => void,
          });
          this.schedule();
        }),
      (entries) => entries.length,
      "entries",
    );
  }
}
