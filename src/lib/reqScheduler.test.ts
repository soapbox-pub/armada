import type { NostrClientREQ, NostrFilter } from "@nostrify/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BULK_YIELD_MS, HOT_FIRST_MS, HOT_GRACE_MS, HOT_IDLE_MS, HotHold, LANE_MOVE_MS, REQ_STALL_MS, ReqScheduler } from "@/lib/reqScheduler";
import { holdHotAuthors, holdsBulkRead, isHotRead } from "@/lib/hotAuthors";

const req = (id: string, ...authors: string[]): NostrClientREQ => ["REQ", id, { kinds: [1059], ...(authors.length ? { authors } : {}), limit: 50 }];
const flush = () => new Promise<void>((r) => queueMicrotask(r));

describe("ReqScheduler", () => {
  let sent: string[];
  let laned: string[];
  let laneUp: boolean;
  let hotAuthors: Set<string>;
  let now: number;
  let s: ReqScheduler;
  const hot = (filters: readonly NostrFilter[]) => filters.every((f) => f.authors?.length && f.authors.every((a) => hotAuthors.has(a)));

  beforeEach(() => {
    sent = [];
    laned = [];
    laneUp = true;
    hotAuthors = new Set();
    now = 1_000;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    s = new ReqScheduler((msg) => sent.push(msg[1]), {
      hot,
      lane: (msg) => (laneUp ? (laned.push(msg[1]), true) : false),
      now: () => now,
      window: 2,
      hold: new HotHold(),
    });
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the window's worth of unanswered REQs on the wire and sends the next as one is answered", async () => {
    for (const id of ["a", "b", "c", "d"]) s.request(req(id));
    await flush();
    expect(sent).toEqual(["a", "b"]);
    expect(s.waiting).toBe(2);
    s.receive(["EOSE", "a"]);
    await flush();
    expect(sent).toEqual(["a", "b", "c"]);
  });

  it("holds no slot for a live subscription, once answered", async () => {
    s.request(req("live"));
    await flush();
    s.receive(["EOSE", "live"]);
    for (const id of ["b", "c", "d"]) s.request(req(id));
    await flush();
    expect(sent).toEqual(["live", "b", "c"]);
  });

  it("sends the open Channel's read on the lane while the connection is busy, ahead of what was queued first", async () => {
    for (const id of ["a", "b", "c"]) s.request(req(id, "other"));
    s.request(req("open", "chan1", "chan2"));
    await flush();
    expect(sent).toEqual(["a", "b"]);
    // The tap marks its addresses hot: its queued read goes at once, on its own connection.
    hotAuthors = new Set(["chan1", "chan2"]);
    s.request(req("page", "chan1"));
    await flush();
    expect(laned).toEqual(["open", "page"]);
    expect(sent).toEqual(["a", "b"]);
    // Lane reads hold no slot of the shared connection's.
    s.receive(["EOSE", "a"]);
    await flush();
    expect(sent).toEqual(["a", "b", "c"]);
  });

  it("sends a hot read on the shared connection when it is free", async () => {
    hotAuthors = new Set(["chan"]);
    s.request(req("page", "chan"));
    await flush();
    expect(sent).toEqual(["page"]);
    expect(laned).toEqual([]);
  });

  it("sends a hot read past the window when the relay has no lane", async () => {
    laneUp = false;
    for (const id of ["a", "b", "c"]) s.request(req(id, "other"));
    await flush();
    hotAuthors = new Set(["chan"]);
    s.request(req("page", "chan"));
    await flush();
    expect(sent).toEqual(["a", "b", "page"]);
  });

  it("queues a read the lane couldn't serve for the shared connection, where its CLOSE is then owed", async () => {
    for (const id of ["a", "b"]) s.request(req(id, "other"));
    await flush();
    hotAuthors = new Set(["chan"]);
    s.request(req("page", "chan"));
    await flush();
    expect(laned).toEqual(["page"]);
    expect(s.forget("a")).toBe("main");
    laneUp = false;
    s.toMain("page");
    await flush();
    expect(sent).toEqual(["a", "b", "page"]);
    expect(s.forget("page")).toBe("main");
  });

  it("owes each CLOSE where its REQ went, and none for a REQ never sent", async () => {
    for (const id of ["a", "b", "c"]) s.request(req(id, "other"));
    await flush();
    hotAuthors = new Set(["chan"]);
    s.request(req("page", "chan"));
    await flush();
    expect(s.forget("page")).toBe("lane");
    expect(s.forget("c")).toBe(false);
    expect(s.forget("a")).toBe("main");
    s.request(req("d"));
    await flush();
    expect(sent).toEqual(["a", "b", "d"]);
    // An id it never held passes the CLOSE through, as before the queue.
    expect(s.forget("unknown")).toBe("main");
  });

  it("is hot only when every filter names only hot authors", async () => {
    hotAuthors = new Set(["chan1"]);
    for (const id of ["a", "b"]) s.request(req(id, "other"));
    s.request(req("wide", "chan1", "other"));
    s.request(["REQ", "nofilter-authors", { kinds: [1059], "#p": ["chan1"] }]);
    await flush();
    expect(sent).toEqual(["a", "b"]);
    expect(laned).toEqual([]);
  });

  it("frees the slot of a REQ the relay CLOSED", async () => {
    for (const id of ["a", "b", "c"]) s.request(req(id));
    await flush();
    s.receive(["CLOSED", "a", "auth-required: all authors must be authenticated"]);
    await flush();
    expect(sent).toEqual(["a", "b", "c"]);
  });

  it("queues a re-send again in its old place, still owing its CLOSE", async () => {
    for (const id of ["a", "b", "c"]) s.request(req(id));
    await flush();
    // A reconnect re-sends what the relay held; it lost them all.
    s.request(req("a"));
    s.request(req("b"));
    await flush();
    expect(sent).toEqual(["a", "b", "a", "b"]);
    s.receive(["EOSE", "a"]);
    await flush();
    expect(sent).toEqual(["a", "b", "a", "b", "c"]);
    expect(s.forget("b")).toBe("main");
  });

  it("keeps a slot for a REQ the relay is silent on, and lets it go once it has been out the stall limit", async () => {
    for (const id of ["a", "b", "c"]) s.request(req(id));
    await flush();
    // Silence is its turn not having come (or the link): another REQ would only queue behind it.
    now += 60_000;
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual(["a", "b"]);
    now += REQ_STALL_MS - 60_000;
    vi.advanceTimersByTime(REQ_STALL_MS - 60_000);
    expect(sent).toEqual(["a", "b", "c"]);
  });

  describe("a re-send of an unanswered REQ", () => {
    let wire: NostrClientREQ[];
    let r: ReqScheduler;
    const ev = (id: string, at: number, kind = 1059) => ({ id, created_at: at, kind, pubkey: "p", tags: [], content: "", sig: "" }) as never;
    /** What NRelay1 sends again after a reconnect: the REQ it last handed the socket under `id`. */
    const held = (id: string) => wire.findLast((m) => m[1] === id)!;
    beforeEach(() => {
      wire = [];
      // A clock past the events' dates, as a relay's are.
      now = 1_000_000_000;
      r = new ReqScheduler((msg) => wire.push(msg), { now: () => now, clock: () => Math.floor(now / 1000), window: 4, hold: new HotHold() });
    });

    it("asks only for what hasn't arrived: from its oldest event on, the limit less what is newer, and what is newer than it all", async () => {
      const msg: NostrClientREQ = ["REQ", "a", { kinds: [1059], authors: ["p"], limit: 200 }];
      r.request(msg);
      await flush();
      r.receive(["EVENT", "a", ev("x", 300)]);
      r.receive(["EVENT", "a", ev("y", 200)]);
      r.receive(["EVENT", "a", ev("z", 200)]);
      // The socket dropped: NRelay1 sends the REQ it holds again.
      r.request(held("a"));
      await flush();
      expect(wire.at(-1)).toEqual([
        "REQ", "a",
        { kinds: [1059], authors: ["p"], limit: 199, until: 200 },
        { kinds: [1059], authors: ["p"], limit: 200, since: 301 },
      ]);
      // A second drop counts from the first send on, the repeated second once, though
      // what NRelay1 holds now is the remainder.
      r.receive(["EVENT", "a", ev("y", 200)]);
      r.receive(["EVENT", "a", ev("w", 100)]);
      r.receive(["EVENT", "a", ev("new", 400)]);
      r.request(held("a"));
      await flush();
      expect(wire.at(-1)).toEqual([
        "REQ", "a",
        { kinds: [1059], authors: ["p"], limit: 196, until: 100 },
        { kinds: [1059], authors: ["p"], limit: 200, since: 401 },
      ]);
      expect(msg).toEqual(["REQ", "a", { kinds: [1059], authors: ["p"], limit: 200 }]);
    });

    it("keeps asking a subscription for what is newer, past its whole stored answer, and leaves an ids filter only what is missing", async () => {
      r.request(["REQ", "a", { kinds: [1059], limit: 2 }]);
      r.request(["REQ", "b", { ids: ["x", "y", "z"] }]);
      await flush();
      r.receive(["EVENT", "a", ev("x", 300)]);
      r.receive(["EVENT", "a", ev("y", 200)]);
      r.receive(["EVENT", "b", ev("y", 200)]);
      r.request(held("a"));
      r.request(held("b"));
      await flush();
      expect(wire.slice(-2)).toEqual([["REQ", "a", { kinds: [1059], limit: 2, since: 301 }], ["REQ", "b", { ids: ["x", "z"] }]]);
    });

    it("asks for nothing more of a whole answer bounded by `until`, still for its EOSE", async () => {
      r.request(["REQ", "a", { kinds: [1059], until: 500, limit: 2 }]);
      await flush();
      r.receive(["EVENT", "a", ev("x", 300)]);
      r.receive(["EVENT", "a", ev("y", 200)]);
      r.request(held("a"));
      await flush();
      expect(wire.at(-1)).toEqual(["REQ", "a", { kinds: [1059], until: 500, limit: 0 }]);
    });

    it("doesn't ask past now for what is newer than a future-dated event", async () => {
      r.request(["REQ", "live", { kinds: [1], since: 100 }]);
      await flush();
      r.receive(["EVENT", "live", ev("ahead", now / 1000 + 3_600, 1)]);
      r.receive(["EVENT", "live", ev("x", 300, 1)]);
      r.request(held("live"));
      await flush();
      expect(wire.at(-1)).toEqual(["REQ", "live", { kinds: [1], since: 100, until: 300 }, { kinds: [1], since: now / 1000 }]);
    });

    it("re-sends unchanged an answer that wasn't newest-first, and one already answered", async () => {
      r.request(["REQ", "a", { kinds: [1059], limit: 10 }]);
      r.request(["REQ", "live", { kinds: [1059], limit: 10 }]);
      await flush();
      r.receive(["EVENT", "a", ev("x", 100)]);
      r.receive(["EVENT", "a", ev("y", 200)]);
      r.receive(["EVENT", "live", ev("x", 100)]);
      r.receive(["EOSE", "live"]);
      r.request(held("a"));
      r.request(held("live"));
      await flush();
      expect(wire.slice(-2)).toEqual([["REQ", "a", { kinds: [1059], limit: 10 }], ["REQ", "live", { kinds: [1059], limit: 10 }]]);
    });

    it("follows each filter of a REQ on its own", async () => {
      const msg: NostrClientREQ = ["REQ", "a", { kinds: [1], limit: 5 }, { kinds: [7], limit: 5 }];
      r.request(msg);
      await flush();
      r.receive(["EVENT", "a", ev("x", 300, 7)]);
      // Not what was asked for: counts toward no filter.
      r.receive(["EVENT", "a", ev("q", 200, 9)]);
      r.request(held("a"));
      await flush();
      expect(wire.at(-1)).toEqual(["REQ", "a", { kinds: [1], limit: 5 }, { kinds: [7], limit: 5, until: 300 }, { kinds: [7], limit: 5, since: 301 }]);
    });

    it("asks only for the rest when sent again after a CLOSED for AUTH, once authenticated", async () => {
      r.request(["REQ", "a", { kinds: [1059], authors: ["p"], until: 500, limit: 10 }]);
      await flush();
      r.receive(["EVENT", "a", ev("x", 300)]);
      r.request(held("a"));
      await flush();
      // The new socket isn't authenticated yet: NRelay1 sends the REQ again once it is.
      r.receive(["CLOSED", "a", "auth-required: authenticate first"]);
      r.request(held("a"));
      await flush();
      expect(wire.at(-1)).toEqual(["REQ", "a", { kinds: [1059], authors: ["p"], until: 300, limit: 10 }]);
      expect(r.forget("a")).toBe("main");
    });
  });

  it("holds reads that may be megabytes to their own few slots, and sends a smaller read past them", async () => {
    const out: string[] = [];
    const r = new ReqScheduler((msg) => out.push(msg[1]), { now: () => now, window: 6, bulkWindow: 2, hold: new HotHold() });
    const bulk = (id: string): NostrClientREQ => ["REQ", id, { kinds: [1059], authors: ["p"], limit: 200 }];
    for (const id of ["a", "b", "c"]) r.request(bulk(id));
    r.request(req("small"));
    await flush();
    expect(out).toEqual(["a", "b", "small"]);
    r.receive(["EOSE", "a"]);
    await flush();
    expect(out).toEqual(["a", "b", "small", "c"]);
  });

  it("moves a hot read waiting on the shared connection to a lane that opens late, unless its answer has begun", async () => {
    hotAuthors.add("h");
    laneUp = false;
    s.request(req("waiting", "h"));
    s.request(req("begun", "h"));
    await flush();
    expect(sent).toEqual(["waiting", "begun"]);
    s.receive(["EVENT", "begun", { id: "e".repeat(64), pubkey: "h", kind: 1059, created_at: 5, tags: [], content: "", sig: "" }]);
    laneUp = true;
    // Just sent: the shared connection may well answer it first.
    expect(s.toLane()).toEqual([]);
    now += LANE_MOVE_MS;
    expect(s.toLane()).toEqual(["waiting"]);
    expect(laned).toEqual(["waiting"]);
    expect(s.onLane("waiting")).toBe(true);
    expect(s.onLane("begun")).toBe(false);
    // Its CLOSE is owed to the lane now.
    expect(s.forget("waiting")).toBe("lane");
  });

  it("holds bulk reads on every connection while a holding read is out, until it is answered or the hold runs out", async () => {
    const hold = new HotHold();
    const bulk = (id: string): NostrClientREQ => ["REQ", id, { kinds: [1059], authors: ["p"], limit: 200 }];
    const one: string[] = [];
    const two: string[] = [];
    const a = new ReqScheduler((msg) => one.push(msg[1]), { hot, holds: hot, now: () => now, hold });
    const b = new ReqScheduler((msg) => two.push(msg[1]), { hot, holds: hot, now: () => now, hold });
    hotAuthors.add("h");
    a.request(req("open", "h"));
    await flush();
    expect(one).toEqual(["open"]);
    // Another relay's bulk read waits; its small one doesn't.
    b.request(bulk("sweep"));
    b.request(req("small", "p"));
    await flush();
    expect(two).toEqual(["small"]);
    // Answered: the rest go once the grace has passed, in case the walk asks its next page.
    a.receive(["EOSE", "open"]);
    now += HOT_GRACE_MS - 1;
    vi.advanceTimersByTime(HOT_GRACE_MS - 1);
    await flush();
    expect(two).toEqual(["small"]);
    now += 1;
    vi.advanceTimersByTime(1);
    await flush();
    expect(two).toEqual(["small", "sweep"]);

    // One the relay is silent on holds them only until its first event is overdue.
    a.request(req("silent", "h"));
    await flush();
    b.request(bulk("late"));
    await flush();
    expect(two).toEqual(["small", "sweep"]);
    now += HOT_FIRST_MS;
    vi.advanceTimersByTime(HOT_FIRST_MS);
    await flush();
    expect(two).toEqual(["small", "sweep", "late"]);

    // One streaming slowly holds them while its events keep coming, but a bulk read waits only so long.
    a.request(req("slow", "h"));
    await flush();
    b.request(bulk("patient"));
    await flush();
    const queuedAt = now;
    const event = (at: number) => ({ id: at.toString(16).padStart(64, "0"), pubkey: "h", kind: 1059, created_at: at, tags: [], content: "", sig: "" });
    const step = async (ms: number, t: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
      a.receive(["EVENT", "slow", event(1_000 - t) as never]);
      await flush();
    };
    await step(HOT_FIRST_MS - 1, 0);
    for (let t = 1; now + HOT_IDLE_MS < queuedAt + BULK_YIELD_MS; t++) {
      await step(HOT_IDLE_MS - 1, t);
      expect(two).toEqual(["small", "sweep", "late"]);
    }
    const left = queuedAt + BULK_YIELD_MS - now;
    now += left;
    vi.advanceTimersByTime(left);
    await flush();
    expect(two).toEqual(["small", "sweep", "late", "patient"]);
  });

  it("sends bulk reads at once past a hot read that doesn't hold: the open Channel's timeline", async () => {
    const hold = new HotHold();
    const bulk = (id: string): NostrClientREQ => ["REQ", id, { kinds: [1059], authors: ["p"], limit: 500 }];
    const one: string[] = [];
    const two: string[] = [];
    const a = new ReqScheduler((msg) => one.push(msg[1]), { hot, holds: () => false, now: () => now, hold });
    const b = new ReqScheduler((msg) => two.push(msg[1]), { hot, holds: () => false, now: () => now, hold });
    hotAuthors.add("h");
    a.request(req("page", "h"));
    await flush();
    expect(one).toEqual(["page"]);
    // The open community's sweep on another relay, and one queued behind the page on its own.
    b.request(bulk("sweep"));
    a.request(bulk("sweep"));
    await flush();
    expect(two).toEqual(["sweep"]);
    expect(one).toEqual(["page", "sweep"]);
  });

  it("holds bulk reads only behind the open Channel's key pages, not behind its timeline", () => {
    const timeline = holdHotAuthors(["stream"]);
    const key = holdHotAuthors(["plane"], 50, true);
    try {
      expect(isHotRead([{ kinds: [1059], authors: ["stream"], limit: 50 }])).toBe(true);
      expect(holdsBulkRead([{ kinds: [1059], authors: ["stream"], limit: 50 }])).toBe(false);
      expect(holdsBulkRead([{ kinds: [1059], authors: ["plane"], limit: 16 }])).toBe(true);
      // Past the pages it is held for, and mixed with a read it isn't held for, it holds nothing.
      expect(holdsBulkRead([{ kinds: [1059], authors: ["plane"], limit: 200 }])).toBe(false);
      expect(holdsBulkRead([{ kinds: [1059], authors: ["plane", "stream"], limit: 16 }])).toBe(false);
    } finally {
      timeline();
      key();
    }
    expect(holdsBulkRead([{ kinds: [1059], authors: ["plane"], limit: 16 }])).toBe(false);
  });

  it("holds an address hot only for the pages it was held for", () => {
    const release = holdHotAuthors(["plane"], 50);
    try {
      expect(isHotRead([{ kinds: [1059], authors: ["plane"], limit: 16 }])).toBe(true);
      expect(isHotRead([{ kinds: [1059], authors: ["plane"], limit: 200 }])).toBe(false);
      expect(isHotRead([{ kinds: [1059], authors: ["plane"] }])).toBe(false);
    } finally {
      release();
    }
    expect(isHotRead([{ kinds: [1059], authors: ["plane"], limit: 16 }])).toBe(false);
  });
});

