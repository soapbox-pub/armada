import { describe, expect, it } from "vitest";

import { PER_MESSAGE_CACHE_MAX, setCapped } from "@/components/chat/transport";

describe("setCapped", () => {
  it("drops the oldest quarter once a per-message cache passes its cap", () => {
    const cache = new Map<string, number>();
    for (let i = 0; i <= PER_MESSAGE_CACHE_MAX; i++) setCapped(cache, `m${i}`, i);
    expect(cache.size).toBe((PER_MESSAGE_CACHE_MAX * 3) / 4);
    // The newest entries survive.
    expect(cache.get(`m${PER_MESSAGE_CACHE_MAX}`)).toBe(PER_MESSAGE_CACHE_MAX);
    expect(cache.has("m0")).toBe(false);
  });

  it("leaves a cache under its cap alone", () => {
    const cache = new Map([["a", 1]]);
    setCapped(cache, "b", 2);
    expect([...cache.keys()]).toEqual(["a", "b"]);
  });
});
