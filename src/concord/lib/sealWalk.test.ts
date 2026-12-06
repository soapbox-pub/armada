import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { describe, expect, it } from "vitest";

import { queryByIds } from "@/concord/lib/sealWalk";

const ev = (id: string) => ({ id, pubkey: "p", kind: 1059, created_at: 1, tags: [], content: "", sig: "" }) as NostrEvent;

/** A relay answering `ids` with the ones it holds after `ms`, or never. */
function relayHolding(held: string[], ms: number | "never") {
  return {
    query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrEvent[]> {
      return new Promise((resolve, reject) => {
        const signal = opts?.signal;
        const fail = () => reject(signal?.reason ?? new Error("aborted"));
        if (signal?.aborted) return fail();
        signal?.addEventListener("abort", fail, { once: true });
        if (ms !== "never") setTimeout(() => resolve(held.filter((id) => filters[0].ids!.includes(id)).map(ev)), ms);
      });
    },
  };
}

describe("queryByIds", () => {
  it("returns once the answers hold every id, without waiting on a relay that hasn't answered", async () => {
    const relays: Record<string, ReturnType<typeof relayHolding>> = {
      fast: relayHolding(["a", "b"], 10),
      stuck: relayHolding(["a", "b"], "never"),
    };
    const started = Date.now();
    const got = await queryByIds({ relay: (url) => relays[url] }, ["fast", "stuck"], { ids: ["a", "b"] }, new AbortController().signal);
    expect(got?.map((e) => e.id).sort()).toEqual(["a", "b"]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("waits for the rest while the answers are partial, and takes their union", async () => {
    const relays: Record<string, ReturnType<typeof relayHolding>> = {
      some: relayHolding(["a"], 10),
      rest: relayHolding(["b"], 200),
    };
    const got = await queryByIds({ relay: (url) => relays[url] }, ["some", "rest"], { ids: ["a", "b", "c"] }, new AbortController().signal);
    expect(got?.map((e) => e.id).sort()).toEqual(["a", "b"]);
  });

  it("is undefined when no relay answered", async () => {
    const failing = { query: () => Promise.reject(new Error("closed")) };
    expect(await queryByIds({ relay: () => failing }, ["x", "y"], { ids: ["a"] }, new AbortController().signal)).toBeUndefined();
  });
});
