// @vitest-environment node
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KV_PAGE } from "@/lib/db/kvPages";

async function fresh() {
  vi.resetModules();
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  const { getArmadaDB } = await import("@/lib/db/armadaDB");
  const cache = await import("@/lib/decryptCache");
  return { kv: getArmadaDB().kv, ...cache };
}

const AUTHOR = "a".repeat(64);
const OTHER = "b".repeat(64);

describe("decrypt cache cleanup", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("forgets a banned author's decrypts without ever listing the whole cache at once", async () => {
    const { kv, decryptCacheKey, forgetDecryptsByAuthor } = await fresh();
    const theirs = ["t1", "t2", "t3"];
    for (let i = 0; i < 300; i++) await kv.set(decryptCacheKey(`o${i}`), JSON.stringify({ kind: 14, pubkey: OTHER, content: `hi ${i}` }));
    for (const id of theirs) await kv.set(decryptCacheKey(id), JSON.stringify({ kind: 14, pubkey: AUTHOR, content: "spam" }));

    const list = vi.spyOn(kv, "list");
    await forgetDecryptsByAuthor(AUTHOR);

    expect(list.mock.calls.length).toBeGreaterThan(1);
    for (const [, opts] of list.mock.calls) expect(opts?.limit).toBeLessThanOrEqual(KV_PAGE);
    for (const id of theirs) expect(await kv.get(decryptCacheKey(id))).toBeUndefined();
    expect(await kv.get(decryptCacheKey("o0"))).toBeDefined();
    expect(await kv.get(decryptCacheKey("o299"))).toBeDefined();
  });
});
