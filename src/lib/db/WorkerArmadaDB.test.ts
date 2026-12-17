// @vitest-environment node
import { IDBDatabase as FakeIDBDatabase, IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openIndexedDBServer, type DbWorkerRequest, type DbWorkerResponse, type IndexedDBServer } from "./indexedDBServer";
import { createWorkerArmadaDB } from "./WorkerArmadaDB";

import type { NostrRumor } from "@/lib/nostrRumor";

const SELF = "a".repeat(64);
const ANA = "b".repeat(64);
const BEN = "c".repeat(64);

let seq = 0;
function dm(from: string, to: string, content = "hi"): NostrRumor {
  seq++;
  return { id: seq.toString(16).padStart(64, "0"), pubkey: from, kind: 14, created_at: 1_700_000_000 + seq, content, tags: [["p", to]] };
}

let dbSeq = 0;
const name = () => "armada-wtest-" + String(++dbSeq);

/** A stand-in Worker hosting the real server, answering a task later as a worker does. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<DbWorkerResponse>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  received: DbWorkerRequest[] = [];
  terminated = false;
  private server: IndexedDBServer | undefined;

  constructor(readonly behaviour: "serve" | "fail", readonly failOp?: string) {
    FakeWorker.instances.push(this);
    if (behaviour === "fail") setTimeout(() => this.onerror?.(), 0);
  }

  postMessage(request: DbWorkerRequest): void {
    this.received.push(request);
    if (this.behaviour === "fail" || this.terminated) return;
    if ("init" in request) {
      this.server = openIndexedDBServer(request.init.name, request.init.fixedTenants);
      return;
    }
    setTimeout(() => {
      const answer = request.op === this.failOp ? Promise.reject(new Error("disk full")) : this.server!.call(request.op, request.payload);
      void answer.then(
        (result) => this.onmessage?.({ data: { id: request.id, result } } as MessageEvent<DbWorkerResponse>),
        (error: Error) => this.onmessage?.({ data: { id: request.id, error: error.message } } as MessageEvent<DbWorkerResponse>),
      );
    }, 0);
  }

  terminate(): void {
    this.terminated = true;
  }
}

function installWorker(behaviour: "serve" | "fail", failOp?: string) {
  const g = globalThis as unknown as { Worker?: unknown; window?: unknown };
  g.window = g;
  g.Worker = class extends FakeWorker {
    constructor() {
      super(behaviour, failOp);
    }
  };
}

beforeEach(() => {
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  FakeWorker.instances = [];
});

afterEach(() => {
  const g = globalThis as unknown as { Worker?: unknown; window?: unknown };
  delete g.Worker;
  delete g.window;
});

describe("WorkerArmadaDB", () => {
  it("files a NIP-17 tenant's rumors under their conversation, by the server's own policy", async () => {
    const db = createWorkerArmadaDB(name(), []);
    const store = db.tenant(`dm17:${SELF}`);
    const toAna = dm(SELF, ANA);
    const fromBen = dm(BEN, SELF);
    await Promise.all([store.event(toAna), store.event(dm(ANA, SELF)), store.event(fromBen)]);
    const ana = await store.query([{ search: `conv:${ANA}` }]);
    expect(ana.map((r) => r.pubkey).sort()).toEqual([ANA, SELF].sort());
    expect((await store.query([{ search: `conv:${BEN}` }])).map((r) => r.id)).toEqual([fromBen.id]);
  });

  it("answers through the worker's messages, and stores again what a wipe deleted", async () => {
    installWorker("serve");
    const db = createWorkerArmadaDB(name(), ["main"]);
    const store = db.tenant("main");
    const rumor = dm(ANA, SELF);
    await store.event(rumor);
    await db.kv.set("k", { a: 1 });
    expect(await store.query([{ ids: [rumor.id] }])).toHaveLength(1);
    expect(await db.kv.get("k")).toEqual({ a: 1 });

    await db.wipe();
    expect(await db.tenant("main").query([{}])).toEqual([]);
    expect(await db.kv.get("k")).toBeUndefined();
    await db.tenant("main").event(rumor);
    expect(await db.tenant("main").query([{ ids: [rumor.id] }])).toHaveLength(1);

    const worker = FakeWorker.instances[0]!;
    expect(worker.received[0]).toEqual({ init: { name: expect.any(String), fixedTenants: ["main"] } });
    expect(worker.received.some((r) => "op" in r && r.op === "wipe")).toBe(true);
  });

  it("rejects with the server's error", async () => {
    installWorker("serve", "count");
    const db = createWorkerArmadaDB(name(), []);
    await expect(db.tenant("main").count([{}])).rejects.toThrow("disk full");
    expect(await db.tenant("main").query([{}])).toEqual([]);
  });

  it("serves on this thread when the worker fails, including the calls it owed", async () => {
    installWorker("fail");
    const db = createWorkerArmadaDB(name(), []);
    const rumor = dm(BEN, SELF);
    // Sent before the failure is known: owed by the worker, then re-run here.
    const write = db.tenant("main").event(rumor);
    await write;
    expect(FakeWorker.instances[0]!.terminated).toBe(true);
    expect(await db.tenant("main").query([{ ids: [rumor.id] }])).toHaveLength(1);
  });

  it("runs a kvOps burst as one transaction, in order", async () => {
    const server = openIndexedDBServer(name(), []);
    await server.call("kvSet", { key: "warm", value: "1" }); // the cold open, outside the count
    const ops = [
      { op: "get", key: "a" },
      { op: "set", key: "a", value: JSON.stringify({ n: 1 }) },
      { op: "get", key: "a" },
      { op: "set", key: "b", value: "2" },
      { op: "delete", key: "a" },
      { op: "get", key: "a" },
      { op: "list", prefix: "b" },
    ];
    const transaction = vi.spyOn(FakeIDBDatabase.prototype, "transaction");
    try {
      const { results } = (await server.call("kvOps", { ops: JSON.stringify(ops) })) as { results: string };
      expect(JSON.parse(results)).toEqual([null, null, JSON.stringify({ n: 1 }), null, null, null, [{ key: "b", value: "2" }]]);
      expect(transaction).toHaveBeenCalledTimes(1);
    } finally {
      transaction.mockRestore();
    }
  });
});
