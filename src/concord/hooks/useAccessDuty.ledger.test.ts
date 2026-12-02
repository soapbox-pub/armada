// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";

import { getArmadaDB } from "@/lib/db/armadaDB";

import { _deliveredLedgerForTests, clearAccessDutyMemory } from "./useAccessDuty";

const ME = "aa".repeat(32);
const CID = "cc".repeat(32);
const CH = "dd".repeat(32);
const MEMBER = "ee".repeat(32);
const key = (epoch: number) => `c2accessled:${ME}:${CID}:${CH}:${epoch}:${MEMBER}`;

describe("the persisted delivery ledger", () => {
  beforeEach(() => {
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    clearAccessDutyMemory();
  });

  it("loads only the held epoch and later, and drops older epochs from storage", async () => {
    const kv = getArmadaDB().kv;
    await Promise.all([1, 2, 3, 4].map((e) => kv.set(key(e), 1)));
    const has = await _deliveredLedgerForTests(ME, CID, new Map([[CH, 3n]]));
    expect([1, 2, 3, 4].map((e) => has(`${CH}:${e}:${MEMBER}`))).toEqual([false, false, true, true]);
    await expect.poll(async () => (await kv.list({ prefix: `c2accessled:${ME}:` })).map((e) => e.key).sort()).toEqual([key(3), key(4)]);
  });
});
