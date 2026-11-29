// @vitest-environment node
/**
 * The synchronous-view-over-async-KV cache.
 *
 * The thing to hold is the gap between construction and the warm landing: a
 * write made during it wins over what the warm reads, because the write is the
 * newer fact. The cache reads KV and nothing else — the one-time copy out of
 * localStorage is a schema migration, covered in `migrations.test.ts`.
 */
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

type KvCacheModule = typeof import("./kvCache");

/** A fresh module graph, so the KV singleton and the registry are new. */
async function freshModule(): Promise<KvCacheModule> {
  vi.resetModules();
  return await import("./kvCache");
}

describe("KvPrefixCache", () => {
  beforeEach(() => {
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    localStorage.clear();
  });

  it("reads back what it writes, and survives a reload", async () => {
    const { KvPrefixCache } = await freshModule();
    const cache = new KvPrefixCache<{ text: string }>({ prefix: "draft:" });
    await cache.ready();

    cache.set("room-a", { text: "hello" });
    expect(cache.get("room-a")).toEqual({ text: "hello" });

    // A second cache over the same prefix is what a reload looks like.
    const reloaded = new KvPrefixCache<{ text: string }>({ prefix: "draft:" });
    expect(reloaded.get("room-a")).toBeUndefined(); // not warmed yet
    await reloaded.ready();
    expect(reloaded.get("room-a")).toEqual({ text: "hello" });
  });

  it("keeps a capped prefix at its cap, dropping the lowest-ranked entries from memory and KV", async () => {
    const { KvPrefixCache } = await freshModule();
    const cache = new KvPrefixCache<number>({ prefix: "stamp:", cap: { max: 10, rank: (at) => at } });
    await cache.ready();
    // Within the tenth of slack nothing is pruned yet.
    for (let i = 0; i < 11; i++) cache.set(`pk${i}`, 1_000 + i);
    expect(cache.ids()).toHaveLength(11);
    cache.set("pk11", 1_011);
    expect(cache.ids().sort()).toEqual(Array.from({ length: 10 }, (_, i) => `pk${i + 2}`).sort());

    await new Promise((resolve) => setTimeout(resolve, 50));
    const reloaded = new KvPrefixCache<number>({ prefix: "stamp:" });
    await reloaded.ready();
    expect(reloaded.ids()).toHaveLength(10);
    expect(reloaded.get("pk0")).toBeUndefined();
  });

  it("prunes a capped prefix that a reload finds past its cap", async () => {
    const { KvPrefixCache } = await freshModule();
    const unbounded = new KvPrefixCache<number>({ prefix: "stamp:" });
    await unbounded.ready();
    for (let i = 0; i < 30; i++) unbounded.set(`pk${i}`, i);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const capped = new KvPrefixCache<number>({ prefix: "stamp:", cap: { max: 10, rank: (at) => at } });
    await capped.ready();
    expect(capped.ids().sort()).toEqual(Array.from({ length: 10 }, (_, i) => `pk${i + 20}`).sort());
  });

  it("lets a write during the warm win over what the warm reads", async () => {
    const { KvPrefixCache } = await freshModule();
    const seed = new KvPrefixCache<string>({ prefix: "draft:" });
    await seed.ready();
    seed.set("room", "on disk");
    // Give the fire-and-forget KV write a turn to land.
    await new Promise((r) => setTimeout(r, 0));

    const cache = new KvPrefixCache<string>({ prefix: "draft:" });
    const warming = cache.ready();
    cache.set("room", "typed just now");
    await warming;

    expect(cache.get("room")).toBe("typed just now");
  });

  it("notifies subscribers when the warm lands", async () => {
    const { KvPrefixCache } = await freshModule();
    const seed = new KvPrefixCache<string>({ prefix: "draft:" });
    await seed.ready();
    seed.set("room", "restored");
    await new Promise((r) => setTimeout(r, 0));

    const cache = new KvPrefixCache<string>({ prefix: "draft:" });
    const listener = vi.fn();
    cache.subscribe(listener);
    await cache.ready();

    expect(listener).toHaveBeenCalled();
    expect(cache.warmed).toBe(true);
  });

  it("drops everything on reset, so a logout can't leak into the next account", async () => {
    const { KvPrefixCache, resetKvCaches } = await freshModule();
    const cache = new KvPrefixCache<string>({ prefix: "draft:" });
    await cache.ready();
    cache.set("room", "private");

    resetKvCaches();

    expect(cache.get("room")).toBeUndefined();
    expect(cache.warmed).toBe(false);
  });
});
