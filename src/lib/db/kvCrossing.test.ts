import { describe, expect, it } from "vitest";

import { KV_CROSSING_CHARS, KV_CROSSING_HEAVY_READS, KV_CROSSING_OPS, takeKvCrossing, type PendingKvOp } from "./NativeArmadaDB";
import { matchesKvRange, resolveKvRange } from "./types";

const noop = () => undefined;
const get = (key: string, urgent = false): PendingKvOp => ({ op: "get", key, resolve: noop, ...(urgent ? { urgent } : {}) });
const set = (key: string, value = "1"): PendingKvOp => ({ op: "set", key, value, resolve: noop, reject: noop });
const del = (key: string): PendingKvOp => ({ op: "delete", key, resolve: noop, reject: noop });
const list = (prefix: string): PendingKvOp => ({ op: "list", prefix, resolve: noop });

/** The rule stated pairwise: an op waits behind any held op it could change or be changed by. */
function conflict(earlier: PendingKvOp, later: PendingKvOp): boolean {
  const writes = (op: PendingKvOp) => op.op === "set" || op.op === "delete";
  if (!writes(earlier) && !writes(later)) return false;
  const touches = (op: PendingKvOp, key: string) => (op.op === "list" ? matchesKvRange(key, resolveKvRange(op)) : op.key === key);
  if (earlier.op !== "list") return touches(later, earlier.key);
  return later.op !== "list" && touches(earlier, later.key);
}

function pairwise(ops: readonly PendingKvOp[]) {
  const take: PendingKvOp[] = [];
  const rest: PendingKvOp[] = [];
  const read = new Set<string>();
  let [distinct, chars, heavy, full] = [0, 0, 0, false];
  for (const op of ops) {
    const behind = rest.some((held) => conflict(held, op));
    const repeat = !behind && op.op === "get" && read.has(op.key);
    const weighs = !repeat && op.op === "get" && !op.urgent && op.key.startsWith("folded:concord2-fold:");
    if (!full && !repeat && take.length > 0 && (distinct >= KV_CROSSING_OPS || chars >= KV_CROSSING_CHARS)) full = true;
    if (behind || (!repeat && (full || (weighs && heavy >= KV_CROSSING_HEAVY_READS && take.length > 0)))) {
      rest.push(op);
      continue;
    }
    take.push(op);
    if (weighs) heavy++;
    if (op.op === "get") read.add(op.key);
    else if (op.op !== "list") read.delete(op.key);
    if (!repeat) distinct++;
    if (op.op === "set") chars += op.value.length;
  }
  return { take, rest };
}

describe("takeKvCrossing", () => {
  it("splits any queue as the pairwise rule does", () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const big = "x".repeat(KV_CROSSING_CHARS / 3);
    for (let round = 0; round < 400; round++) {
      const key = () => (rand(4) === 0 ? `folded:concord2-fold:${rand(6)}` : `k${rand(3)}:${rand(30)}`);
      let queue = Array.from({ length: rand(300) }, (): PendingKvOp => {
        const roll = rand(20);
        if (roll < 11) return get(key(), rand(8) === 0);
        if (roll < 16) return set(key(), rand(40) === 0 ? big : "1");
        if (roll < 18) return del(key());
        return list(["k0:", "k1:", "folded:", ""][rand(4)]!);
      });
      while (queue.length > 0) {
        const got = takeKvCrossing(queue);
        const want = pairwise(queue);
        expect(got.take.map((op) => queue.indexOf(op))).toEqual(want.take.map((op) => queue.indexOf(op)));
        expect(got.rest.map((op) => queue.indexOf(op))).toEqual(want.rest.map((op) => queue.indexOf(op)));
        expect(got.take.length).toBeGreaterThan(0);
        queue = got.rest;
      }
    }
  });
});
