import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";

import {
  concordArrivalFact,
  concordArrivalKey,
  concordArrivalsChannelRev,
  concordAt,
  forgetConcordArrivals,
  noteConcordArrivals,
  readConcordArrivals,
  refreshConcordArrivals,
  subscribeConcordArrivals,
} from "@/concord/lib/concordArrivals";
import { KIND_COMMENT, KIND_MESSAGE, KIND_REACTION } from "@/concord/lib/kinds";
import { getArmadaDB } from "@/lib/db/armadaDB";

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();

const ME = "a".repeat(64);
const PEER = "b".repeat(64);
const CH = "c".repeat(64);
const row = (rumorId: string, createdAt: number, over: Partial<{ author: string; kind: number }> = {}) => ({
  rumorId,
  author: over.author ?? PEER,
  kind: over.kind ?? KIND_MESSAGE,
  createdAt,
  channelIdHex: CH,
});

describe("concordArrivalFact", () => {
  it("dates a message or thread reply by its arrival only past the skew", () => {
    expect(concordArrivalFact(ME, row("1", 1000), 1002)).toBeUndefined();
    expect(concordArrivalFact(ME, row("1", 1000), 1180)).toEqual({ at: 1180, sent: 1000, channel: CH });
    expect(concordArrivalFact(ME, row("1", 1000, { kind: KIND_COMMENT }), 1180)?.at).toBe(1180);
  });

  it("never dates the viewer's own message or a side event by arrival", () => {
    expect(concordArrivalFact(ME, row("1", 1000, { author: ME }), 1180)).toBeUndefined();
    expect(concordArrivalFact(ME, row("1", 1000, { kind: KIND_REACTION }), 1180)).toBeUndefined();
  });

  it("records nothing for a message dated after it arrived: concordAt never reads it", () => {
    expect(concordArrivalFact(ME, row("1", 1180), 1000)).toBeUndefined();
  });
});

describe("concordAt", () => {
  it("counts a message from the later of its date and its recorded arrival", () => {
    const arrivals = new Map([["late", { at: 2000, sent: 1000, channel: CH }]]);
    expect(concordAt({ rumorId: "late", createdAt: 1000 }, arrivals)).toBe(2000);
    expect(concordAt({ rumorId: "other", createdAt: 1000 }, arrivals)).toBe(1000);
    expect(concordAt({ rumorId: "late", createdAt: 1000 }, undefined)).toBe(1000);
  });
});

describe("recorded arrivals", () => {
  it("are kept per account in KV and read back after the memo is dropped", async () => {
    const now = Math.floor(Date.now() / 1000);
    await noteConcordArrivals(ME, [row("slow", now - 180), row("prompt", now - 1), row("mine", now - 180, { author: ME })], now);
    expect([...(await readConcordArrivals(ME)).keys()]).toEqual(["slow"]);
    forgetConcordArrivals();
    expect((await readConcordArrivals(ME)).get("slow")).toEqual({ at: now, sent: now - 180, channel: CH });
    expect((await readConcordArrivals(PEER)).size).toBe(0);
  });

  it("merge another writer's facts into the same map, bumping only their channel", async () => {
    forgetConcordArrivals();
    const OTHER = "e".repeat(64);
    const now = Math.floor(Date.now() / 1000);
    const map = await readConcordArrivals(ME);
    const before = { ch: concordArrivalsChannelRev(CH), other: concordArrivalsChannelRev(OTHER) };
    let notified = 0;
    const off = subscribeConcordArrivals(() => notified++);
    // The Android service wrote this one while the page slept.
    await getArmadaDB().kv.set(concordArrivalKey(ME, "svc"), { at: now, sent: now - 300, channel: OTHER });
    refreshConcordArrivals();
    await vi.waitFor(() => expect(map.has("svc")).toBe(true));
    expect(await readConcordArrivals(ME)).toBe(map);
    expect(concordArrivalsChannelRev(OTHER)).toBe(before.other + 1);
    expect(concordArrivalsChannelRev(CH)).toBe(before.ch);
    // Nothing new: a second refresh notifies nobody.
    const seen = notified;
    refreshConcordArrivals();
    await readConcordArrivals(ME);
    await new Promise((r) => setTimeout(r, 20));
    expect(notified).toBe(seen);
    off();
  });

  it("record quietly for a caller whose own write re-renders the readers", async () => {
    forgetConcordArrivals();
    const now = Math.floor(Date.now() / 1000);
    await readConcordArrivals(ME);
    const before = concordArrivalsChannelRev(CH);
    let notified = 0;
    const off = subscribeConcordArrivals(() => notified++);
    await noteConcordArrivals(ME, [row("quiet", now - 60)], now, { notify: false });
    expect(notified).toBe(0);
    expect(concordArrivalsChannelRev(CH)).toBe(before + 1);
    expect((await readConcordArrivals(ME)).get("quiet")?.at).toBe(now);
    off();
  });

  it("drop a fact past the retention when the memo loads", async () => {
    const old = Math.floor(Date.now() / 1000) - 40 * 24 * 60 * 60;
    await getArmadaDB().kv.set(concordArrivalKey(ME, "ancient"), { at: old, sent: old - 300, channel: CH });
    forgetConcordArrivals();
    expect((await readConcordArrivals(ME)).has("ancient")).toBe(false);
    expect(await getArmadaDB().kv.get(concordArrivalKey(ME, "ancient"))).toBeUndefined();
  });
});
