import { expect, it } from "vitest";

import { takeKvCrossing, type PendingKvOp } from "./NativeArmadaDB";

it("drains a queue of tens of thousands without holding the thread", () => {
  const noop = () => undefined;
  let queue = Array.from({ length: 30_000 }, (_, i): PendingKvOp =>
    i % 2 ? { op: "set", key: `fact:${i}`, value: "1", resolve: noop, reject: noop } : { op: "get", key: `fact:${i}`, resolve: noop });
  let worst = 0;
  while (queue.length > 0) {
    const start = performance.now();
    queue = takeKvCrossing(queue).rest;
    worst = Math.max(worst, performance.now() - start);
  }
  expect(worst).toBeLessThan(100);
}, 60_000);
