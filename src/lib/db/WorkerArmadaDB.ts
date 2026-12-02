/**
 * The {@link ArmadaDB} transport for the web: {@link IndexedDBArmadaDB} runs in a
 * dedicated worker (`armadaDb.worker.ts`) and the page holds a `NativeArmadaDB`
 * over `postMessage`, so the batching and read-your-writes ordering are the ones
 * the native platforms already use. A worker that can't start or dies falls back
 * to the same server on this thread, re-running what it still owed: every call is
 * idempotent (a stored id stores nothing, a set or remove repeats its result).
 */
import { NativeArmadaDB } from "./NativeArmadaDB";
import { openIndexedDBServer, type DbWorkerRequest, type DbWorkerResponse, type IndexedDBServer } from "./indexedDBServer";

import type { ArmadaDBPlugin } from "./NativeArmadaDB";

/** A page that can host the worker. Not a service worker, which keeps its own store. */
export function canRunArmadaDbWorker(): boolean {
  return typeof window !== "undefined" && typeof Worker !== "undefined" && typeof indexedDB !== "undefined";
}

/** The web store over the worker; IndexedDB databases are prefixed `name`. */
export function createWorkerArmadaDB(name: string, fixedTenants: readonly string[]): NativeArmadaDB {
  // Reads cross whole: a worker's answer is a string clone, not a phone's Java heap.
  return new NativeArmadaDB(workerBridge(name, fixedTenants), { pagedReads: false });
}

interface OwedCall {
  op: string;
  payload?: Record<string, unknown>;
  resolve(result: unknown): void;
  reject(error: unknown): void;
}

function workerBridge(name: string, fixedTenants: readonly string[]): ArmadaDBPlugin {
  let local: IndexedDBServer | undefined;
  const runLocal = (op: string, payload?: Record<string, unknown>) =>
    (local ??= openIndexedDBServer(name, [...fixedTenants])).call(op, payload);

  const owed = new Map<number, OwedCall>();
  let nextId = 0;
  let worker: Worker | null = null;

  const fallBack = () => {
    worker?.terminate();
    worker = null;
    const calls = [...owed.values()];
    owed.clear();
    for (const call of calls) runLocal(call.op, call.payload).then(call.resolve, call.reject);
  };

  try {
    worker = new Worker(new URL("./armadaDb.worker.ts", import.meta.url), { type: "module", name: "armada-db" });
    worker.onmessage = (event: MessageEvent<DbWorkerResponse>) => {
      const reply = event.data;
      const call = owed.get(reply.id);
      if (!call) return;
      owed.delete(reply.id);
      if ("error" in reply) call.reject(new Error(reply.error));
      else call.resolve(reply.result);
    };
    worker.onerror = fallBack;
    worker.onmessageerror = fallBack;
    worker.postMessage({ init: { name, fixedTenants: [...fixedTenants] } } satisfies DbWorkerRequest);
  } catch {
    worker = null;
  }

  const call = <T>(op: string, payload?: Record<string, unknown>): Promise<T> => {
    if (!worker) return runLocal(op, payload) as Promise<T>;
    const target = worker;
    return new Promise<T>((resolve, reject) => {
      const id = nextId++;
      owed.set(id, { op, payload, resolve: resolve as (result: unknown) => void, reject });
      try {
        target.postMessage({ id, op, ...(payload ? { payload } : {}) } satisfies DbWorkerRequest);
      } catch {
        fallBack();
      }
    });
  };

  return {
    query: (options) => call("query", options),
    event: (options) => call("event", options),
    count: (options) => call("count", options),
    remove: (options) => call("remove", options),
    tenants: () => call("tenants"),
    kvGet: (options) => call("kvGet", options),
    kvSet: (options) => call("kvSet", options),
    kvDelete: (options) => call("kvDelete", options),
    kvList: (options) => call("kvList", options),
    kvOps: (options) => call("kvOps", options),
    wipe: () => call("wipe"),
    forget: (options) => call("forget", options),
    usage: () => call("usage"),
  };
}
