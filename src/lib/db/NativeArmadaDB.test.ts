// @vitest-environment node
/**
 * The native bridge adapter, against a stand-in for the native store.
 *
 * What is under test here is the TRANSPORT, not the query engine: the engine is
 * Kotlin on Android and Swift on iOS, and `ArmadaDbTest.kt` / `ArmadaDbTests.swift`
 * run the conformance suite against each directly. What can go wrong on this
 * side is everything around it — a filter that doesn't survive
 * `JSON.stringify`, a burst that crosses the bridge a thousand times instead of
 * once, a KV value that comes back as a string.
 *
 * The stand-in is the TypeScript SQLite adapter, which is the same design and
 * the same schema, so a protocol mismatch shows up as a wrong answer rather than
 * as a passing test against a mock that agrees with whatever it was handed.
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";
import type { ArmadaSqlDriver, SqlRow, SqlValue } from "./driver";

/**
 * A stand-in for `ArmadaDbPlugin.kt`, speaking the same JSON-text protocol.
 * Hoisted because `vi.mock`'s factory runs before the module body.
 */
const native = vi.hoisted(() => {
  /** `queryRows`/`queryChars`: the most rows / JSON chars any one query crossing carried. */
  const calls = { query: 0, queryRows: 0, queryChars: 0, overflow: 0, event: 0, count: 0, remove: 0, kvSet: 0, kvOps: 0 };
  /** Every `kvOps` batch as sent, for asserting what crossed. */
  const kvBatches: Array<Array<{ op: string; key?: string }>> = [];
  let store: {
    queryTenantPage(tenant: string, filter: NostrFilter, before?: number, opts?: { maxChars?: number }): Promise<{ rumors: NostrRumor[]; next?: number }>;
    queryTenant(tenant: string, filters: NostrFilter[], opts?: { maxChars?: number }): Promise<NostrRumor[]>;
    tenant(id: string): {
      query(filters: NostrFilter[]): Promise<NostrRumor[]>;
      event(rumor: NostrRumor): Promise<void>;
      count(filters: NostrFilter[]): Promise<{ count: number; approximate: boolean }>;
      remove(filters: NostrFilter[]): Promise<void>;
    };
    kv: {
      get<T>(key: string): Promise<T | undefined>;
      set<T>(key: string, value: T): Promise<void>;
      delete(key: string): Promise<void>;
      list<T>(
        selector?: { prefix?: string; start?: string; end?: string },
        opts?: { limit?: number; reverse?: boolean },
      ): Promise<{ key: string; value: T }[]>;
    };
  };

  return {
    calls,
    kvBatches,
    /** Mutable so the adapter's platform gate can be tested on both natives. */
    platform: "android" as string,
    pluginAvailable: true,
    /** A desktop shell from before `queryPage`, which refuses the op. */
    noQueryPage: false,
    use(next: typeof store) {
      store = next;
      for (const key of Object.keys(calls) as (keyof typeof calls)[]) calls[key] = 0;
    },
    plugin: {
      async query({ tenant, filters, maxChars }: { tenant: string; filters: string; maxChars?: number }) {
        calls.query++;
        store.tenant(tenant);
        let rumors: NostrRumor[];
        try {
          rumors = await store.queryTenant(tenant, JSON.parse(filters) as NostrFilter[], maxChars === undefined ? undefined : { maxChars });
        } catch (error) {
          if ((error as Error).name !== "ReadTooLarge") throw error;
          calls.overflow++;
          return { overflow: true };
        }
        const text = JSON.stringify(rumors);
        calls.queryRows = Math.max(calls.queryRows, rumors.length);
        calls.queryChars = Math.max(calls.queryChars, text.length);
        return { rumors: text };
      },
      async queryPage({ tenant, filter, before, maxChars }: { tenant: string; filter: string; before?: string; maxChars?: number }) {
        if (native.noQueryPage) throw new Error("Unknown ArmadaDB op: queryPage");
        calls.query++;
        const page = await store.queryTenantPage(
          tenant,
          JSON.parse(filter) as NostrFilter,
          before === undefined ? undefined : Number(before),
          maxChars === undefined ? undefined : { maxChars },
        );
        const text = JSON.stringify(page.rumors);
        calls.queryRows = Math.max(calls.queryRows, page.rumors.length);
        calls.queryChars = Math.max(calls.queryChars, text.length);
        return { rumors: text, ...(page.next !== undefined ? { next: String(page.next) } : {}) };
      },
      async event({ tenant, rumors }: { tenant: string; rumors: string }) {
        calls.event++;
        const batch = JSON.parse(rumors) as NostrRumor[];
        await Promise.all(batch.map((rumor) => store.tenant(tenant).event(rumor)));
      },
      async count({ tenant, filters }: { tenant: string; filters: string }) {
        calls.count++;
        return await store.tenant(tenant).count(JSON.parse(filters) as NostrFilter[]);
      },
      async remove({ tenant, filters }: { tenant: string; filters: string }) {
        calls.remove++;
        await store.tenant(tenant).remove(JSON.parse(filters) as NostrFilter[]);
      },
      async tenants() {
        return { tenants: JSON.stringify([]) };
      },
      // The native side stores opaque JSON TEXT, so the stand-in has to as
      // well: a stub that kept the live value would hide a serialization bug.
      async kvGet({ key }: { key: string }) {
        const value = await store.kv.get<string>(key);
        return value === undefined ? {} : { value };
      },
      async kvSet({ key, value }: { key: string; value: string }) {
        calls.kvSet++;
        await store.kv.set(key, value);
      },
      async kvDelete({ key }: { key: string }) {
        await store.kv.delete(key);
      },
      async kvList(
        { prefix, start, end, limit, reverse }: {
          prefix?: string;
          start?: string;
          end?: string;
          limit?: number;
          reverse?: boolean;
        },
      ) {
        // Values cross as the JSON TEXT they are stored as, which for this
        // stand-in means the string the backing store handed back.
        const entries = await store.kv.list<string>({ prefix, start, end }, { limit, reverse });
        return { entries: JSON.stringify(entries) };
      },
      // The batched KV crossing (see `NativeKV.flush`): ops in arrival order,
      // results aligned positionally, values still opaque JSON TEXT.
      async kvOps({ ops }: { ops: string }) {
        calls.kvOps++;
        kvBatches.push(JSON.parse(ops));
        const batch = JSON.parse(ops) as Array<
          | { op: "get"; key: string }
          | { op: "set"; key: string; value: string }
          | { op: "delete"; key: string }
          | { op: "list"; prefix?: string; start?: string; end?: string; limit?: number; reverse?: boolean }
        >;
        const results: Array<string | null | Array<{ key: string; value: string }>> = [];
        for (const op of batch) {
          if (op.op === "get") {
            const value = await store.kv.get<string>(op.key);
            results.push(value === undefined ? null : value);
          } else if (op.op === "set") {
            calls.kvSet++;
            await store.kv.set(op.key, op.value);
            results.push(null);
          } else if (op.op === "delete") {
            await store.kv.delete(op.key);
            results.push(null);
          } else {
            const { prefix, start, end, limit, reverse } = op;
            results.push(await store.kv.list<string>({ prefix, start, end }, { limit, reverse }));
          }
        }
        return { results: JSON.stringify(results) };
      },
      async wipe() {},
    },
  };
});

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    getPlatform: () => native.platform,
    isPluginAvailable: () => native.pluginAvailable,
    isNativePlatform: () => native.platform !== "web",
  },
  registerPlugin: () => native.plugin,
}));

const { hasNativeArmadaDB, KV_CROSSING_CHARS, KV_CROSSING_HEAVY_READS, KV_CROSSING_OPS, KV_LIST_PAGE, NativeArmadaDB, READ_CHARS, READ_PAGE } = await import("./NativeArmadaDB");
const { kvPages } = await import("./kvPages");
const { SqliteArmadaDB } = await import("./SqliteArmadaDB");

/** The whole driver contract, over Node's built-in SQLite. */
class NodeSqlDriver implements ArmadaSqlDriver {
  private readonly db = new DatabaseSync(":memory:");

  run(sql: string, params: SqlValue[] = []): void {
    this.db.prepare(sql).run(...params);
  }

  all(sql: string, params: SqlValue[] = []): SqlRow[] {
    return this.db.prepare(sql).all(...params) as SqlRow[];
  }

  close(): void {
    this.db.close();
  }
}

let seq = 0;

function rumor(partial: Partial<NostrRumor> = {}): NostrRumor {
  seq++;
  return {
    id: partial.id ?? `id-${String(seq).padStart(4, "0")}`,
    pubkey: "pk-default",
    kind: 1,
    created_at: 1000 + seq,
    content: "",
    tags: [],
    ...partial,
  };
}

describe("NativeArmadaDB", () => {
  let backing: InstanceType<typeof SqliteArmadaDB>;
  let db: InstanceType<typeof NativeArmadaDB>;

  beforeEach(() => {
    backing = new SqliteArmadaDB(new NodeSqlDriver());
    native.use(backing);
    native.noQueryPage = false;
    db = new NativeArmadaDB();
  });

  afterEach(async () => {
    await backing.close().catch(() => undefined);
  });

  it("is selected on the platforms that implement it, when the plugin is present", () => {
    for (const platform of ["android", "ios"]) {
      native.platform = platform;
      expect(hasNativeArmadaDB()).toBe(true);
    }

    // A platform with no implementation must fall through to IndexedDB rather
    // than reach a `registerPlugin` proxy with nothing behind it.
    for (const platform of ["web", "electron"]) {
      native.platform = platform;
      expect(hasNativeArmadaDB()).toBe(false);
    }

    // And so must a build whose plugin failed to register: answering `true`
    // here would make every read reject instead of opening the web store.
    native.platform = "ios";
    native.pluginAvailable = false;
    expect(hasNativeArmadaDB()).toBe(false);

    native.platform = "android";
    native.pluginAvailable = true;
  });

  it("returns the same store for a tenant id", () => {
    expect(db.tenant("c2:abc")).toBe(db.tenant("c2:abc"));
  });

  it("stores and reads back a rumor", async () => {
    const r = rumor({ tags: [["channel", "chan-1"]] });
    await db.tenant("c2:abc").event(r);

    expect(await db.tenant("c2:abc").query([{ "#channel": ["chan-1"] }])).toEqual([r]);
  });

  it("isolates tenants", async () => {
    await db.tenant("a").event(rumor({ id: "a" }));
    await db.tenant("b").event(rumor({ id: "b" }));

    expect((await db.tenant("a").query([{}])).map((r) => r.id)).toEqual(["a"]);
    expect((await db.tenant("b").query([{}])).map((r) => r.id)).toEqual(["b"]);
  });

  it("strips a signature before it crosses the bridge", async () => {
    const signed = { ...rumor({ id: "a" }), sig: "f".repeat(128) };
    await db.tenant("t").event(signed);

    const [stored] = await db.tenant("t").query([{}]);
    expect(stored).not.toHaveProperty("sig");
  });

  it("crosses the bridge ONCE for a burst of writes", async () => {
    await Promise.all([
      db.tenant("t").event(rumor({ id: "a" })),
      db.tenant("t").event(rumor({ id: "b" })),
      db.tenant("t").event(rumor({ id: "c" })),
    ]);

    expect(native.calls.event).toBe(1);
    expect((await db.tenant("t").query([{}])).length).toBe(3);
  });

  // The other half of the story the write test above tells. Writes fold a
  // same-tick burst into ONE crossing (`flush()`); reads have no such fold, so
  // this pins the cost as a number. It is a characterization, not a wish: the
  // adapter's own comment says "The call count matters as much as the total,"
  // and until there is a coalescing or dedup layer to beat it, these are the
  // baselines it has to beat.
  it("crosses the bridge ONCE PER READ — reads are not coalesced", async () => {
    await db.tenant("t").event(rumor({ id: "a" }));
    native.calls.query = 0;

    // Three reads issued in the same tick, before anyone awaits. Unlike the
    // write burst, each is its own hop onto the single plugin thread and its
    // own turn of the native lock.
    await Promise.all([
      db.tenant("t").query([{ ids: ["a"] }]),
      db.tenant("t").query([{ ids: ["a"] }]),
      db.tenant("t").query([{ ids: ["a"] }]),
    ]);

    expect(native.calls.query).toBe(3);
  });

  it("does not dedup identical in-flight reads — call count scales with fan-out", async () => {
    await db.tenant("t").event(rumor({ id: "a" }));

    // The concrete lever for the perceived lag: a component tree that fans out
    // into N reads pays N crossings, even when the reads are byte-identical and
    // in flight at the same moment. Nothing between `query()` and the bridge
    // collapses them, so the crossing count is exactly the read count — the
    // number a future in-flight cache would drive toward 1.
    for (const fanOut of [1, 5, 20]) {
      native.calls.query = 0;
      await Promise.all(
        Array.from({ length: fanOut }, () => db.tenant("t").query([{ ids: ["a"] }])),
      );
      expect(native.calls.query).toBe(fanOut);
    }
  });

  it("carries every filter term across", async () => {
    await db.tenant("t").event(rumor({ id: "a", pubkey: "alice", kind: 1, created_at: 100 }));
    await db.tenant("t").event(rumor({ id: "b", pubkey: "bob", kind: 7, created_at: 200 }));

    expect((await db.tenant("t").query([{ ids: ["b"] }])).map((r) => r.id)).toEqual(["b"]);
    expect((await db.tenant("t").query([{ authors: ["alice"] }])).map((r) => r.id)).toEqual(["a"]);
    expect((await db.tenant("t").query([{ kinds: [7] }])).map((r) => r.id)).toEqual(["b"]);
    expect((await db.tenant("t").query([{ since: 200 }])).map((r) => r.id)).toEqual(["b"]);
    expect((await db.tenant("t").query([{ until: 100 }])).map((r) => r.id)).toEqual(["a"]);
    expect((await db.tenant("t").query([{ limit: 1 }])).map((r) => r.id)).toEqual(["b"]);
  });

  describe("reads larger than a page", () => {
    /** `n` rows, `perSecond` to each second, oldest at `from`. */
    async function seed(n: number, perSecond = 1, from = 10_000): Promise<void> {
      await Promise.all(Array.from({ length: n }, (_, i) =>
        db.tenant("t").event(rumor({ id: `r${String(i).padStart(6, "0")}`, created_at: from + Math.floor(i / perSecond) }))));
      native.calls.query = 0;
      native.calls.queryRows = 0;
    }

    /** What the engine answers in one unpaged read, for comparison. */
    const whole = (filters: NostrFilter[]) => backing.tenant("t").query(filters);

    it("answers an unlimited read in bounded crossings, identical to one read", async () => {
      await seed(2 * READ_PAGE + 7, 3);
      const got = await db.tenant("t").query([{ kinds: [1] }]);
      expect(got).toEqual(await whole([{ kinds: [1] }]));
      expect(got).toHaveLength(2 * READ_PAGE + 7);
      expect(native.calls.query).toBeGreaterThan(1);
    });

    it("keeps a small unlimited read to one crossing", async () => {
      await seed(10);
      await db.tenant("t").query([{ kinds: [1] }]);
      expect(native.calls.query).toBe(1);
    });

    it("reads a second holding more than a page a page at a time, and moves past it", async () => {
      await seed(READ_PAGE + 50, READ_PAGE + 50, 20_000);
      await db.tenant("t").event(rumor({ id: "older", created_at: 19_999 }));
      const got = await db.tenant("t").query([{}]);
      expect(got).toEqual(await whole([{}]));
      expect(got.at(-1)!.id).toBe("older");
      // A sender dates their rumors, so one second can hold any number: no crossing carries more than a page.
      expect(native.calls.queryRows).toBeLessThanOrEqual(READ_PAGE);
    });

    it("cuts a limit inside a crowded second where one read would", async () => {
      await seed(3 * READ_PAGE, 2 * READ_PAGE);
      const limit = READ_PAGE + 123;
      expect(await db.tenant("t").query([{ limit }])).toEqual(await whole([{ limit }]));
      expect(native.calls.queryRows).toBeLessThanOrEqual(READ_PAGE);
    });

    it("walks by date on a shell without queryPage", async () => {
      native.noQueryPage = true;
      await seed(2 * READ_PAGE + 7, 3);
      expect(await db.tenant("t").query([{ kinds: [1] }])).toEqual(await whole([{ kinds: [1] }]));
      expect(native.calls.query).toBeGreaterThan(1);
    });

    it("honours a limit above a page, and since/until", async () => {
      await seed(3 * READ_PAGE);
      const limit = READ_PAGE + 123;
      expect(await db.tenant("t").query([{ limit }])).toEqual(await whole([{ limit }]));
      const window = { since: 10_100, until: 10_000 + 2 * READ_PAGE + 5 };
      expect(await db.tenant("t").query([window])).toEqual(await whole([window]));
    });

    describe("by size", () => {
      /** 40 rows of ~110 KB: 4.4M chars, past {@link READ_CHARS}. */
      const BIG = 110_000;
      async function seedBig(): Promise<string[]> {
        const ids = Array.from({ length: 40 }, (_, i) => `big${String(i).padStart(3, "0")}`);
        await Promise.all(ids.map((id, i) =>
          db.tenant("t").event(rumor({ id, created_at: 30_000 + i, kind: i % 2 ? 7 : 1, content: "y".repeat(BIG) }))));
        for (const key of Object.keys(native.calls) as (keyof typeof native.calls)[]) native.calls[key] = 0;
        return ids;
      }
      /** One row past the budget is the most a crossing may carry. */
      const crossingCap = READ_CHARS + BIG + 1000;

      it("re-reads a limited read whose answer would pass the budget a page at a time", async () => {
        await seedBig();
        const got = await db.tenant("t").query([{ limit: 100 }]);
        expect(got).toEqual(await whole([{ limit: 100 }]));
        expect(native.calls.overflow).toBe(1);
        expect(native.calls.query).toBeGreaterThan(2);
        expect(native.calls.queryChars).toBeLessThanOrEqual(crossingCap);
      });

      it("pages each filter of an overflowing read on its own, and merges them", async () => {
        await seedBig();
        const filters: NostrFilter[] = [{ kinds: [1], limit: 30 }, { kinds: [7], limit: 30 }, { limit: 3 }];
        expect(await db.tenant("t").query(filters)).toEqual(await whole(filters));
        expect(native.calls.queryChars).toBeLessThanOrEqual(crossingCap);
      });

      it("splits an overflowing ids read into chunks", async () => {
        const ids = await seedBig();
        expect(await db.tenant("t").query([{ ids }])).toEqual(await whole([{ ids }]));
        expect(native.calls.overflow).toBe(1);
        expect(native.calls.queryChars).toBeLessThanOrEqual(crossingCap);
        // The limit applies before the budget: five rows fit in one answer.
        native.calls.query = 0;
        expect(await db.tenant("t").query([{ ids, limit: 5 }])).toEqual(await whole([{ ids, limit: 5 }]));
        expect(native.calls.query).toBe(1);
      });

      it("pages an unlimited read by size too", async () => {
        await seedBig();
        expect(await db.tenant("t").query([{ kinds: [1, 7] }])).toEqual(await whole([{ kinds: [1, 7] }]));
        expect(native.calls.overflow).toBe(0);
        expect(native.calls.queryChars).toBeLessThanOrEqual(crossingCap);
      });

      it("keeps a read under the budget to one crossing", async () => {
        await seedBig();
        expect(await db.tenant("t").query([{ limit: 10 }])).toHaveLength(10);
        expect(native.calls.query).toBe(1);
      });
    });

    it("merges a paged filter with bounded ones, deduped and newest first", async () => {
      await seed(READ_PAGE + 10);
      const filters: NostrFilter[] = [{ ids: ["r000003"] }, { kinds: [1] }, { limit: 5 }];
      expect(await db.tenant("t").query(filters)).toEqual(await whole(filters));
    });
  });

  it("counts and removes", async () => {
    await db.tenant("t").event(rumor({ id: "a", kind: 1 }));
    await db.tenant("t").event(rumor({ id: "b", kind: 7 }));

    expect(await db.tenant("t").count([{}])).toEqual({ count: 2, approximate: false });

    await db.tenant("t").remove([{ kinds: [7] }]);
    expect((await db.tenant("t").query([{}])).map((r) => r.id)).toEqual(["a"]);
  });

  it("round-trips kv values through JSON, not through the bridge's guesses", async () => {
    await db.kv.set("obj", { a: 1, b: ["x"] });
    await db.kv.set("num", 0);
    await db.kv.set("bool", false);
    await db.kv.set("str", "");

    expect(await db.kv.get("obj")).toEqual({ a: 1, b: ["x"] });
    expect(await db.kv.get("num")).toBe(0);
    expect(await db.kv.get("bool")).toBe(false);
    expect(await db.kv.get("str")).toBe("");
    expect(await db.kv.get("missing")).toBeUndefined();
  });

  it("normalizes an out-of-contract value to null rather than throwing", async () => {
    await db.kv.set("undef", undefined);
    expect(await db.kv.get("undef")).toBeNull();
  });

  it("deletes and prefix-scans kv entries", async () => {
    await db.kv.set("a:1", 1);
    await db.kv.set("a:2", 2);
    await db.kv.set("b:1", 3);

    // Values come back with the keys, having crossed the bridge as JSON text.
    expect(await db.kv.list({ prefix: "a:" })).toEqual([
      { key: "a:1", value: 1 },
      { key: "a:2", value: 2 },
    ]);

    await db.kv.delete("a:1");
    expect(await db.kv.list({ prefix: "a:" })).toEqual([{ key: "a:2", value: 2 }]);
    // Deleting a key that was never set is a no-op, not an error.
    await db.kv.delete("a:1");
  });

  it("carries a range selector across the bridge", async () => {
    for (const n of [1, 2, 3, 4]) await db.kv.set(`log:${n}`, n);

    expect(await db.kv.list({ prefix: "log:", start: "log:3" })).toEqual([
      { key: "log:3", value: 3 },
      { key: "log:4", value: 4 },
    ]);
    expect(await db.kv.list({ prefix: "log:" }, { reverse: true, limit: 1 })).toEqual([
      { key: "log:4", value: 4 },
    ]);
  });

  it("a read flushes writes queued but not yet awaited (read-your-writes)", async () => {
    // A write whose promise is never awaited before the read. The read must
    // still observe it: callers rely on program order, not on remembering to
    // await every fire-and-forget write. Before the drain-before-read flush
    // this crossed the bridge for the query BEFORE the write's microtask ran,
    // so the read came back empty.
    db.tenant("t").event(rumor({ id: "a" }));
    expect((await db.tenant("t").query([{}])).map((r) => r.id)).toEqual(["a"]);

    // Same for count and remove: each acts after the writes program-ordered
    // before it.
    db.tenant("t").event(rumor({ id: "b" }));
    expect(await db.tenant("t").count([{}])).toEqual({ count: 2, approximate: false });

    db.tenant("t").event(rumor({ id: "c" }));
    await db.tenant("t").remove([{ ids: ["a"] }]);
    expect((await db.tenant("t").query([{}])).map((r) => r.id).sort()).toEqual(["b", "c"]);
  });

  it("sends a key read several times in one crossing once, and hands each reader its own value", async () => {
    await db.kv.set("dup:list", { entries: [1, 2] });
    native.kvBatches.length = 0;

    const reads = await Promise.all([
      db.kv.get<{ entries: number[] }>("dup:list"),
      db.kv.get<{ entries: number[] }>("dup:list"),
      db.kv.get<{ entries: number[] }>("dup:other"),
      db.kv.get<{ entries: number[] }>("dup:list"),
    ]);

    expect(native.kvBatches).toEqual([[
      { op: "get", key: "dup:list" },
      { op: "get", key: "dup:other" },
    ]]);
    expect(reads).toEqual([{ entries: [1, 2] }, { entries: [1, 2] }, undefined, { entries: [1, 2] }]);
    // Separate parses, so one reader mutating its copy can't reach another's.
    reads[0]!.entries.push(3);
    expect(reads[1]).toEqual({ entries: [1, 2] });
  });

  it("re-reads a key written between two reads of it in one crossing", async () => {
    await db.kv.set("dup:k", "old");
    native.kvBatches.length = 0;

    const [before, , after] = await Promise.all([
      db.kv.get("dup:k"),
      db.kv.set("dup:k", "new"),
      db.kv.get("dup:k"),
    ]);

    expect(before).toBe("old");
    expect(after).toBe("new");
    expect(native.kvBatches[0]!.filter((op) => op.op === "get")).toHaveLength(2);
  });

  it("coalesces a same-tick kv burst into one crossing, in arrival order", async () => {
    // A burst issued before anyone awaits — every op crosses the bridge ONCE,
    // and the list at the end observes every write queued ahead of it.
    const [, , got, listed] = await Promise.all([
      db.kv.set("burst:1", 1),
      db.kv.set("burst:2", 2),
      db.kv.get("burst:1"),
      db.kv.list({ prefix: "burst:" }),
    ]);

    expect(native.calls.kvOps).toBe(1);
    expect(got).toBe(1);
    expect(listed).toEqual([
      { key: "burst:1", value: 1 },
      { key: "burst:2", value: 2 },
    ]);
  });

  it("splits a burst past the crossing cap into crossings that keep its order", async () => {
    native.kvBatches.length = 0;
    const sets = Array.from({ length: KV_CROSSING_OPS * 2 + 5 }, (_, i) => db.kv.set(`cap:${i}`, i));
    // Repeats of one read ride along without counting toward the cap.
    const reads = Array.from({ length: 100 }, () => db.kv.get<number>("cap:0"));
    const listed = db.kv.list<number>({ prefix: "cap:" });
    await Promise.all(sets);

    expect(native.kvBatches.map((batch) => batch.length)).toEqual([KV_CROSSING_OPS, KV_CROSSING_OPS, 7]);
    expect(native.kvBatches.flat().filter((op) => op.op === "get")).toHaveLength(1);
    expect(await Promise.all(reads)).toEqual(Array(100).fill(0));
    expect((await listed).length).toBe(KV_CROSSING_OPS * 2 + 5);
  });

  it("carries every community's control snapshot a few to a crossing, with small reads alongside", async () => {
    const folds = Array.from({ length: 7 }, (_, i) => `folded:concord2-fold:${i}`);
    await Promise.all(folds.map((k, i) => db.kv.set(k, i)));
    native.kvBatches.length = 0;
    const reads = folds.flatMap((k) => [db.kv.get<number>(k), db.kv.get<number>(`small:${k}`)]);
    await Promise.all(reads);
    const heavyPer = native.kvBatches.map((batch) => batch.filter((op) => String(op.key ?? "").startsWith("folded:concord2-fold:")).length);
    expect(heavyPer).toEqual([2, 2, 2, 1]);
    expect(Math.max(...heavyPer)).toBe(KV_CROSSING_HEAVY_READS);
    expect(await Promise.all(reads)).toEqual(folds.flatMap((_, i) => [i, undefined]));
  });

  it("carries small reads past held snapshot reads, and keeps what touches a held key behind it", async () => {
    const folds = Array.from({ length: 7 }, (_, i) => `folded:concord2-fold:${i}`);
    await Promise.all([...folds.map((k, i) => db.kv.set(k, i)), db.kv.set("small:a", "a")]);
    native.kvBatches.length = 0;
    const reads = folds.map((k) => db.kv.get<number>(k));
    const small = db.kv.get<string>("small:a");
    // Queued after the read of the last snapshot, so it must not overtake it.
    const write = db.kv.set(folds[6]!, 60);
    const listed = db.kv.list<number>({ prefix: "folded:concord2-fold:" });
    const after = db.kv.get<number>(folds[6]!);
    expect(await small).toBe("a");
    expect(await Promise.all(reads)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    await write;
    expect((await listed).find((e) => e.key === folds[6])?.value).toBe(60);
    expect(await after).toBe(60);
    // The small read crossed first; the write, the list and the re-read after the read they follow.
    expect(native.kvBatches[0]!.some((op) => op.key === "small:a")).toBe(true);
    const at = (pred: (op: { op: string; key?: string }) => boolean) => native.kvBatches.findIndex((b) => b.some(pred));
    const readSix = at((op) => op.op === "get" && op.key === folds[6]);
    expect(at((op) => op.op === "set" && op.key === folds[6])).toBeGreaterThanOrEqual(readSix);
    expect(at((op) => op.op === "list")).toBeGreaterThanOrEqual(readSix);
  });

  it("sends a prioritized snapshot read with the next crossing, queued or not yet", async () => {
    const folds = Array.from({ length: 9 }, (_, i) => `folded:concord2-fold:${i}`);
    await Promise.all(folds.map((k, i) => db.kv.set(k, i)));
    native.kvBatches.length = 0;
    db.kv.prioritize?.(folds[8]!);
    const reads = folds.map((k) => db.kv.get<number>(k));
    db.kv.prioritize?.(folds[7]!);
    expect(await Promise.all(reads)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const first = native.kvBatches[0]!.map((op) => op.key);
    expect(first).toContain(folds[8]);
    expect(first).toContain(folds[7]);
  });

  it("lists a prefix larger than a page a page per crossing, whole and in order", async () => {
    const keys = Array.from({ length: 300 }, (_, i) => `big:${String(i).padStart(4, "0")}`);
    await Promise.all(keys.map((k, i) => db.kv.set(k, i)));
    native.kvBatches.length = 0;

    const all = await db.kv.list<number>({ prefix: "big:" });
    expect(all.map((e) => e.key)).toEqual(keys);
    const lists = native.kvBatches.flat().filter((op) => op.op === "list");
    expect(lists.length).toBe(Math.ceil(300 / KV_LIST_PAGE));
    expect(lists.every((op) => (op as { limit?: number }).limit! <= KV_LIST_PAGE)).toBe(true);

    expect((await db.kv.list<number>({ prefix: "big:" }, { reverse: true })).map((e) => e.key)).toEqual([...keys].reverse());
    expect((await db.kv.list<number>({ prefix: "big:" }, { limit: 200 })).map((e) => e.key)).toEqual(keys.slice(0, 200));
    expect((await db.kv.list<number>({ prefix: "big:", start: "big:0250" })).map((e) => e.key)).toEqual(keys.slice(250));
  });

  it("walks a prefix a page at a time", async () => {
    const keys = Array.from({ length: 70 }, (_, i) => `walk:${String(i).padStart(3, "0")}`);
    await Promise.all(keys.map((k) => db.kv.set(k, "v")));
    const pages: string[][] = [];
    for await (const page of kvPages(db.kv, "walk:", 32)) pages.push(page.map((e) => e.key));
    expect(pages.map((p) => p.length)).toEqual([32, 32, 6]);
    expect(pages.flat()).toEqual(keys);
  });

  it("closes a crossing once its writes pass the size cap", async () => {
    native.kvBatches.length = 0;
    const big = "x".repeat(KV_CROSSING_CHARS / 2);
    await Promise.all([db.kv.set("big:1", big), db.kv.set("big:2", big), db.kv.set("big:3", big)]);
    expect(native.kvBatches.map((batch) => batch.length)).toEqual([2, 1]);
  });
});

/** Yield a macrotask, so the next enqueue lands in a later turn of the loop. */
const macrotask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A bridge whose crossings can be STALLED, standing in for the loaded phone:
 * on Android every `event`/`kvOps` call is a hop onto Capacitor's single plugin
 * thread and a turn of one native lock, and under an ingest storm a crossing
 * takes real wall-clock time to return. What matters here is the batch bridge's
 * behaviour while a crossing is in flight — so the fake counts crossings, records
 * each batch's size, and only completes them when the test opens the gate.
 */
function stallableBridge() {
  const eventBatches: number[] = [];
  const kvBatches: number[] = [];
  /** Every crossing in the order the native side actually executed it. */
  const log: string[] = [];
  const rumors = new Map<string, Map<string, NostrRumor>>();
  const kv = new Map<string, string>();

  let open = false;
  let waiters: Array<() => void> = [];
  const gate = () => (open ? Promise.resolve() : new Promise<void>((r) => waiters.push(r)));

  const bridge = {
    async event({ tenant, rumors: json }: { tenant: string; rumors: string }) {
      const batch = JSON.parse(json) as NostrRumor[];
      eventBatches.push(batch.length);
      log.push(`w:${batch.length}`);
      await gate();
      const t = rumors.get(tenant) ?? new Map<string, NostrRumor>();
      for (const r of batch) t.set(r.id, r);
      rumors.set(tenant, t);
    },
    async query({ tenant }: { tenant: string; filters: string }) {
      log.push("r");
      return { rumors: JSON.stringify([...(rumors.get(tenant)?.values() ?? [])]) };
    },
    async kvOps({ ops }: { ops: string }) {
      const batch = JSON.parse(ops) as Array<{ op: string; key?: string; value?: string }>;
      kvBatches.push(batch.length);
      await gate();
      const results: Array<string | null> = [];
      for (const op of batch) {
        if (op.op === "set") {
          kv.set(op.key!, op.value!);
          results.push(null);
        } else if (op.op === "get") {
          results.push(kv.get(op.key!) ?? null);
        } else {
          results.push(null);
        }
      }
      return { results: JSON.stringify(results) };
    },
    async count() {
      return { count: 0, approximate: false };
    },
    async remove() {},
    async tenants() {
      return { tenants: JSON.stringify([]) };
    },
    async kvGet() {
      return {};
    },
    async kvSet() {},
    async kvDelete() {},
    async kvList() {
      return { entries: JSON.stringify([]) };
    },
    async wipe() {},
  };

  return {
    bridge: bridge as unknown as ConstructorParameters<typeof NativeArmadaDB>[0],
    eventBatches,
    kvBatches,
    log,
    /** Complete every stalled crossing and let future ones pass straight through. */
    release() {
      open = true;
      const pending = waiters;
      waiters = [];
      for (const w of pending) w();
    },
  };
}

describe("NativeArmadaDB under a stalled bridge (the loaded device)", () => {
  it("folds writes that arrive during an in-flight crossing into the NEXT single crossing", async () => {
    const { bridge, eventBatches, release } = stallableBridge();
    const db = new NativeArmadaDB(bridge);
    const t = db.tenant("c2:x");

    // First write starts the drain; its crossing stalls (the phone mid-storm).
    const first = t.event(rumor({ id: "a" }));
    await macrotask(); // let the flush microtask run and reach the stalled bridge

    // Three more writes arrive while the first crossing is still outstanding,
    // each in its own macrotask — exactly how relay events land, one per socket
    // message. Before the single-in-flight drain, each spawned its OWN concurrent
    // crossing, so this was four crossings; now they accumulate behind the one
    // in flight.
    const rest: Promise<void>[] = [];
    for (const id of ["b", "c", "d"]) {
      rest.push(t.event(rumor({ id })));
      await macrotask();
    }

    release();
    await Promise.all([first, ...rest]);

    // One crossing for the first write, one for everything that piled up behind
    // it — not one per write.
    expect(eventBatches).toEqual([1, 3]);
    expect((await t.query([{}])).map((r) => r.id).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("puts a read behind the FOLDED write crossings, not one per write", async () => {
    // The whole case for fixing this in the fold rather than with a second
    // SQLite connection: Capacitor runs every plugin call on ONE background
    // thread (a single FIFO consumer), so a read's latency is however many write
    // crossings sit ahead of it — a second connection cannot dequeue it any
    // sooner. Fold the writes and the read is behind two crossings instead of
    // four; the count of crossings ahead of the read is the thing the fold
    // moves, and it is exactly what the read waits on.
    const { bridge, log, release } = stallableBridge();
    const db = new NativeArmadaDB(bridge);
    const t = db.tenant("c2:x");

    const writes = [t.event(rumor({ id: "a" }))];
    await macrotask();
    for (const id of ["b", "c", "d"]) {
      writes.push(t.event(rumor({ id })));
      await macrotask();
    }

    // A reader arrives while the writes are still outstanding.
    const read = t.query([{}]);
    await macrotask();

    release();
    const rows = await read;
    await Promise.all(writes);

    // Two write crossings precede the read, not four — and read-your-writes
    // still holds across the fold.
    expect(log).toEqual(["w:1", "w:3", "r"]);
    expect(rows.map((r) => r.id).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("folds kv ops that arrive during an in-flight crossing the same way", async () => {
    const { bridge, kvBatches, release } = stallableBridge();
    const db = new NativeArmadaDB(bridge);

    const first = db.kv.set("k:a", 1);
    await macrotask();

    const rest: Promise<void>[] = [];
    for (const [k, v] of [["k:b", 2], ["k:c", 3], ["k:d", 4]] as const) {
      rest.push(db.kv.set(k, v));
      await macrotask();
    }

    release();
    await Promise.all([first, ...rest]);

    expect(kvBatches).toEqual([1, 3]);
  });

  it("lets a read cross under a steady write stream instead of waiting for the drain to idle", async () => {
    // A relay backfill is one write per socket message for as long as it
    // lasts, and a crossing that is slower than the arrival rate means the
    // drain never finds `pending` empty. A read must wait only for the writes
    // program-ordered before it — the batch in flight plus the one queued
    // behind it — not for the stream to end.
    const log: string[] = [];
    const bridge = {
      async event({ rumors: json }: { tenant: string; rumors: string }) {
        log.push(`w:${(JSON.parse(json) as unknown[]).length}`);
        await macrotask();
        await macrotask();
      },
      async query() {
        log.push("r");
        return { rumors: "[]" };
      },
    } as unknown as ConstructorParameters<typeof NativeArmadaDB>[0];
    const t = new NativeArmadaDB(bridge).tenant("c2:x");

    void t.event(rumor({ id: "0" }));
    await macrotask();
    let readCrossedAt = -1;
    const read = t.query([{}]).then(() => (readCrossedAt = log.indexOf("r")));

    for (let i = 1; i <= 20; i++) {
      void t.event(rumor({ id: String(i) }));
      await macrotask();
    }
    await read;

    // The read crossed while the stream was still running, behind the two
    // batches ahead of it and no more.
    expect(readCrossedAt).toBeGreaterThan(-1);
    expect(readCrossedAt).toBeLessThanOrEqual(3);
    expect(log.length).toBeGreaterThan(readCrossedAt + 1);
  });

  it("rejects an aborted read promptly while it is waiting on writes", async () => {
    const { bridge } = stallableBridge();
    const db = new NativeArmadaDB(bridge);
    const t = db.tenant("c2:x");

    void t.event(rumor({ id: "a" }));
    await macrotask(); // the crossing is now in flight and stalled

    const ctl = new AbortController();
    const read = t.query([{}], { signal: ctl.signal });
    ctl.abort(new Error("timeout"));

    // The bridge is never released: the read must settle on the abort alone.
    await expect(read).rejects.toThrow("timeout");
  });

  it("does not hold a read behind a write that arrives after it", async () => {
    // Only the FIRST crossing ever completes; every later one stalls forever.
    let releaseFirst: (() => void) | undefined;
    let crossings = 0;
    const bridge = {
      async event() {
        if (crossings++ === 0) await new Promise<void>((r) => (releaseFirst = r));
        else await new Promise<never>(() => {});
      },
      async query() {
        return { rumors: "[]" };
      },
    } as unknown as ConstructorParameters<typeof NativeArmadaDB>[0];
    const t = new NativeArmadaDB(bridge).tenant("c2:x");

    void t.event(rumor({ id: "a" }));
    await macrotask();
    const read = t.query([{}]);
    await macrotask();
    // Queued after the read: not something the read has to wait for, and its
    // crossing will never finish.
    void t.event(rumor({ id: "b" }));

    releaseFirst!();
    await expect(read).resolves.toEqual([]);
  });

  it("settles every kv op in a batch when one stored value no longer parses, and drains what queued behind it", async () => {
    // A row the native side hands back as non-JSON text must cost only ITS
    // get (a miss), not the rest of the batch — and the ops that arrived while
    // that crossing was in flight still cross on the next lap rather than
    // waiting for some unrelated caller to schedule a drain.
    const kvBatches: number[] = [];
    let release: (() => void) | undefined;
    const bridge = {
      async kvOps({ ops }: { ops: string }) {
        const batch = JSON.parse(ops) as Array<{ op: string; key: string }>;
        kvBatches.push(batch.length);
        if (kvBatches.length === 1) await new Promise<void>((r) => (release = r));
        const results = batch.map((op) => (op.op === "get" ? (op.key === "bad" ? "{not json" : '"ok"') : null));
        return { results: JSON.stringify(results) };
      },
    } as unknown as ConstructorParameters<typeof NativeArmadaDB>[0];
    const db = new NativeArmadaDB(bridge);

    const first = Promise.all([db.kv.get("bad"), db.kv.get("good")]);
    await macrotask(); // the first crossing is in flight and stalled
    const later = db.kv.get("good");
    await macrotask();

    release!();
    expect(await first).toEqual([undefined, "ok"]);
    expect(await later).toBe("ok");
    expect(kvBatches).toEqual([2, 1]);
  });
});
