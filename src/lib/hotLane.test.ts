import type { NostrClientREQ, NostrRelayMsg } from "@nostrify/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HotLane, LANE_CONNECT_MS, LANE_IDLE_MS, LANE_OPEN_MS } from "@/lib/hotLane";

class FakeSocket {
  sent: unknown[] = [];
  closed = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.(new Event("open"));
  }
  relay(msg: unknown[]) {
    this.onmessage?.({ data: JSON.stringify(msg) } as MessageEvent);
  }
  drop() {
    this.onclose?.({} as CloseEvent);
  }
}

const req = (id: string): NostrClientREQ => ["REQ", id, { kinds: [1059], authors: ["a".repeat(64)], limit: 50 }];
const ev = { id: "e".repeat(64), pubkey: "a".repeat(64), kind: 1059, created_at: 1, tags: [], content: "", sig: "f".repeat(128) };

describe("HotLane", () => {
  let sockets: FakeSocket[];
  let delivered: NostrRelayMsg[];
  let gated: string[];
  let down: Array<{ ids: string[]; refused: boolean }>;
  let late: string[][];
  let ups: number;
  let lane: HotLane;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    sockets = [];
    delivered = [];
    gated = [];
    down = [];
    late = [];
    ups = 0;
    lane = new HotLane("wss://relay.test", {
      deliver: (msg) => delivered.push(msg),
      gated: (id) => gated.push(id),
      late: (ids) => late.push(ids),
      up: () => ups++,
      down: (ids, refused) => down.push({ ids, refused }),
    }, () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    });
  });
  afterEach(() => vi.useRealTimers());

  it("sends its reads once open and delivers what the relay answers for them", () => {
    lane.send(req("one"));
    expect(sockets).toHaveLength(1);
    expect(sockets[0].sent).toEqual([]);
    sockets[0].open();
    lane.send(req("two"));
    expect(sockets[0].sent.map((m) => (m as unknown[])[1])).toEqual(["one", "two"]);
    sockets[0].relay(["EVENT", "one", ev]);
    sockets[0].relay(["EOSE", "one"]);
    sockets[0].relay(["AUTH", "challenge"]);
    expect(delivered.map((m) => m[0])).toEqual(["EVENT", "EOSE"]);
  });

  it("closes a read on the relay, drops what comes for it after, and closes itself once idle", () => {
    lane.send(req("one"));
    sockets[0].open();
    lane.close("one");
    expect(sockets[0].sent.at(-1)).toEqual(["CLOSE", "one"]);
    sockets[0].relay(["EVENT", "one", ev]);
    expect(delivered).toEqual([]);
    vi.advanceTimersByTime(LANE_IDLE_MS);
    expect(sockets[0].closed).toBe(true);
    // A later read opens a new one.
    lane.send(req("two"));
    expect(sockets).toHaveLength(2);
  });

  it("hands back a read the relay wants authenticated, without delivering the refusal", () => {
    lane.send(req("one"));
    sockets[0].open();
    sockets[0].relay(["CLOSED", "one", "auth-required: all authors must be authenticated"]);
    expect(gated).toEqual(["one"]);
    expect(delivered).toEqual([]);
    sockets[0].relay(["CLOSED", "two", "error: unknown"]);
    expect(delivered).toEqual([]);
  });

  it("delivers any other CLOSED as the relay's answer", () => {
    lane.send(req("one"));
    sockets[0].open();
    sockets[0].relay(["CLOSED", "one", "error: too many subscriptions"]);
    expect(delivered).toEqual([["CLOSED", "one", "error: too many subscriptions"]]);
  });

  it("hands back reads it is slow to open for, and goes on connecting for the next ones", () => {
    lane.send(req("one"));
    lane.send(req("two"));
    expect(lane.ready).toBe(true);
    vi.advanceTimersByTime(LANE_OPEN_MS);
    expect(late).toEqual([["one", "two"]]);
    expect(down).toEqual([]);
    expect(sockets[0].closed).toBe(false);
    expect(lane.ready).toBe(false);
    // Open late: what is sent from now on goes out on it, and nothing handed back is resent.
    sockets[0].open();
    expect(ups).toBe(1);
    expect(lane.ready).toBe(true);
    lane.send(req("three"));
    expect(sockets[0].sent.map((m) => (m as unknown[])[1])).toEqual(["three"]);
  });

  it("is given up, refused, when it never opens", () => {
    lane.send(req("one"));
    vi.advanceTimersByTime(LANE_CONNECT_MS);
    expect(late).toEqual([["one"]]);
    expect(down).toEqual([{ ids: [], refused: true }]);
    expect(sockets[0].closed).toBe(true);
    expect(lane.ready).toBe(true);
  });

  it("hands back its reads, refused, when the relay closes it before it opens", () => {
    lane.send(req("one"));
    sockets[0].drop();
    expect(down).toEqual([{ ids: ["one"], refused: true }]);
  });

  it("hands back what was on it when it drops after opening", () => {
    lane.send(req("one"));
    sockets[0].open();
    sockets[0].drop();
    expect(down).toEqual([{ ids: ["one"], refused: false }]);
  });

  it("shuts down without handing anything back", () => {
    lane.send(req("one"));
    sockets[0].open();
    lane.shutdown();
    expect(sockets[0].closed).toBe(true);
    expect(down).toEqual([]);
  });
});
