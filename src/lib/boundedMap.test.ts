import { afterEach, describe, expect, it, vi } from "vitest";

import { BoundedMap, clearBoundedMaps } from "@/lib/boundedMap";

describe("BoundedMap", () => {
  it("holds at most `max` entries, dropping the least recently used", () => {
    const map = new BoundedMap<string, number>({ name: "test:count", max: 3 });
    map.set("a", 1).set("b", 2).set("c", 3);
    map.get("a"); // a is now the most recent
    map.set("d", 4);
    expect([...map.keys()]).toEqual(["c", "a", "d"]);
    // peek doesn't count as a use
    map.peek("c");
    map.set("e", 5);
    expect(map.has("c")).toBe(false);
  });

  it("holds at most `maxSize` units, however few entries that is", () => {
    const evicted: string[] = [];
    const map = new BoundedMap<string, string>({
      name: "test:size",
      max: 1000,
      maxSize: 10,
      sizeOf: (v) => v.length,
      onEvict: (_, k) => evicted.push(k),
    });
    map.set("a", "xxxx").set("b", "xxxx").set("c", "xxxx");
    expect(map.totalSize).toBeLessThanOrEqual(10);
    expect(evicted).toEqual(["a"]);
    // Replacing a value re-counts it rather than adding to it.
    map.set("c", "x");
    expect(map.totalSize).toBe(5);
    // An entry bigger than the budget is still held: the one just set is never evicted.
    map.set("big", "x".repeat(50));
    expect([...map.keys()]).toEqual(["big"]);
  });

  it("is emptied on logout unless it keeps facts about public content", () => {
    const decrypted = new BoundedMap<string, string>({ name: "test:plain", max: 10 });
    const facts = new BoundedMap<string, boolean>({ name: "test:facts", max: 10, keepOnLogout: true });
    decrypted.set("id", "secret");
    facts.set("id", true);
    clearBoundedMaps();
    expect(decrypted.size).toBe(0);
    expect(facts.get("id")).toBe(true);
  });

  it("refuses a size budget it can't measure", () => {
    expect(() => new BoundedMap({ name: "test:bad", max: 1, maxSize: 1 })).toThrow();
  });

  describe("maxAgeMs", () => {
    afterEach(() => vi.useRealTimers());

    it("lets entries untouched for that long go, and keeps one a lookup touched", () => {
      vi.useFakeTimers();
      const evicted: string[] = [];
      const map = new BoundedMap<string, number>({ name: "test:age", max: 10, maxAgeMs: 60_000, onEvict: (_v, k) => evicted.push(k) });
      map.set("a", 1).set("b", 2);
      vi.advanceTimersByTime(30_000);
      expect(map.get("b")).toBe(2);
      vi.advanceTimersByTime(40_000);
      expect([...map.keys()]).toEqual(["b"]);
      expect(evicted).toEqual(["a"]);
      vi.advanceTimersByTime(60_000);
      expect(map.size).toBe(0);
      expect(evicted).toEqual(["a", "b"]);
    });

    it("ages by the set alone when a lookup doesn't touch", () => {
      vi.useFakeTimers();
      const map = new BoundedMap<string, number>({ name: "test:age-peek", max: 10, maxAgeMs: 60_000, touchOnGet: false });
      map.set("a", 1);
      vi.advanceTimersByTime(30_000);
      map.get("a");
      vi.advanceTimersByTime(40_000);
      expect(map.size).toBe(0);
    });

    it("schedules nothing while empty, and nothing after a clear", () => {
      vi.useFakeTimers();
      const map = new BoundedMap<string, number>({ name: "test:age-idle", max: 10, maxAgeMs: 60_000 });
      expect(vi.getTimerCount()).toBe(0);
      map.set("a", 1);
      expect(vi.getTimerCount()).toBe(1);
      map.clear();
      expect(vi.getTimerCount()).toBe(0);
      map.set("b", 2);
      vi.advanceTimersByTime(70_000);
      expect(map.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
