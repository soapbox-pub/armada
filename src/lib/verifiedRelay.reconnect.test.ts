/**
 * A REQ that NRelay1 sends again after a reconnect asks only for what of its answer
 * hasn't arrived (`remainderOf`). Driven through the real VerifiedRelay, NRelay1 and
 * websocket-ts, over sockets the test drops mid-answer, against a relay that answers
 * each REQ newest first and streams a new event to every open subscription it matches.
 */
import { matchFilters, type Filter } from "nostr-tools/filter";
import { getEventHash, type NostrEvent } from "nostr-tools/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VerifiedRelay } from "./verifiedRelay";
import { ecVerifyBatch as inlineEcVerify } from "./verifyPool";

/** A browser WebSocket the test opens, feeds and drops; it keeps what the server would. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  /** Every REQ this socket was sent, as [id, ...filters]. */
  readonly reqs: Array<[string, ...Filter[]]> = [];
  /** The subscriptions the server holds open on this socket. */
  readonly subs = new Map<string, Filter[]>();
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  send(data: string): void {
    const msg = JSON.parse(data) as [string, string, ...Filter[]];
    if (msg[0] === "REQ") {
      this.reqs.push([msg[1], ...msg.slice(2)] as [string, ...Filter[]]);
      this.subs.set(msg[1], msg.slice(2) as Filter[]);
    }
    if (msg[0] === "CLOSE") this.subs.delete(msg[1]);
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.fire("open", { type: "open" });
  }

  emit(msg: unknown[]): void {
    this.fire("message", { type: "message", data: JSON.stringify(msg) });
  }

  /** The connection drops, and the server forgets its subscriptions. */
  drop(): void {
    this.readyState = FakeSocket.CLOSED;
    this.subs.clear();
    this.fire("close", { type: "close", code: 1006 });
  }

  private fire(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }
}

/** A relay's answer to a REQ, as strfry gives it: each filter newest first, ties by id, its `limit` honored. */
function answer(stored: NostrEvent[], filters: Filter[]): NostrEvent[] {
  const out = new Map<string, NostrEvent>();
  for (const filter of filters) {
    const hits = stored
      .filter((e) => matchFilters([filter], e))
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
    for (const e of hits.slice(0, filter.limit ?? Infinity)) out.set(e.id, e);
  }
  return [...out.values()];
}

const PK = "a".repeat(64);

/** A gift wrap by `PK` dated `at` (wraps skip the signature check; their id is still their hash). */
function wrap(at: number, n: number): NostrEvent {
  const event = { kind: 1059, pubkey: PK, created_at: at, tags: [], content: `wrap ${n}` };
  return { ...event, id: getEventHash(event), sig: "00".repeat(64) };
}

async function socket(n: number): Promise<FakeSocket> {
  await vi.waitFor(() => expect(FakeSocket.all.length).toBeGreaterThanOrEqual(n));
  return FakeSocket.all[n - 1];
}

async function req(on: FakeSocket): Promise<[string, ...Filter[]]> {
  await vi.waitFor(() => expect(on.reqs.length).toBeGreaterThan(0));
  return on.reqs[0];
}

describe("a REQ sent again after its socket dropped", () => {
  let relay: VerifiedRelay;

  beforeEach(() => {
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    relay = new VerifiedRelay("wss://relay.test", {
      // Reconnect at once.
      backoff: { retries: 0, current: 1, next: () => 1, reset: () => undefined },
      idleTimeout: false,
      skipVerify: (event) => event.kind === 1059,
      ecVerify: inlineEcVerify,
    });
  });

  afterEach(() => {
    void relay.close();
    vi.unstubAllGlobals();
  });

  it("still gets the whole page when the socket drops twice during its answer", async () => {
    const stored = Array.from({ length: 1000 }, (_, i) => wrap(10_000 - i, i));
    const filter: Filter = { kinds: [1059], authors: [PK], limit: 500 };
    const s1 = await socket(1);
    s1.open();
    const page = relay.query([filter]);

    const [id, ...first] = await req(s1);
    // 300 of the answer's 500 arrive, then the connection drops.
    for (const event of answer(stored, first).slice(0, 300)) s1.emit(["EVENT", id, event]);
    s1.drop();

    const s2 = await socket(2);
    s2.open();
    const [, ...second] = await req(s2);
    // The answer to the re-send begins, and the connection drops again.
    for (const event of answer(stored, second).slice(0, 151)) s2.emit(["EVENT", id, event]);
    s2.drop();

    const s3 = await socket(3);
    s3.open();
    const [, ...third] = await req(s3);
    for (const event of answer(stored, third)) s3.emit(["EVENT", id, event]);
    s3.emit(["EOSE", id]);

    const got = await page;
    expect(got.length, `REQs on the wire: ${JSON.stringify([first, second, third])}`).toBe(500);
    expect(new Set(got.map((e) => e.id))).toEqual(new Set(answer(stored, [filter]).map((e) => e.id)));
  });

  it("keeps a live subscription hearing new events after a drop before its EOSE", async () => {
    const stored = Array.from({ length: 5 }, (_, i) => wrap(9_000 - i, i));
    const s1 = await socket(1);
    s1.open();
    const heard: string[] = [];
    const controller = new AbortController();
    void (async () => {
      for await (const msg of relay.req([{ kinds: [1059], authors: [PK], since: 5_000 }], { signal: controller.signal })) {
        if (msg[0] === "EVENT") heard.push(msg[2].id);
      }
    })().catch(() => undefined);

    const [id, ...first] = await req(s1);
    // Three of the stored events arrive, then the connection drops before the EOSE.
    for (const event of answer(stored, first).slice(0, 3)) s1.emit(["EVENT", id, event]);
    s1.drop();

    const s2 = await socket(2);
    s2.open();
    const [, ...second] = await req(s2);
    for (const event of answer(stored, second)) s2.emit(["EVENT", id, event]);
    s2.emit(["EOSE", id]);

    // Published now: the relay streams it to every subscription on the socket it matches.
    const fresh = wrap(10_000, 99);
    for (const [sub, filters] of s2.subs) if (matchFilters(filters, fresh)) s2.emit(["EVENT", sub, fresh]);

    try {
      await vi.waitFor(() => expect(heard).toContain(fresh.id));
    } catch {
      expect.fail(`the new event never reached the subscription; it was re-sent as ${JSON.stringify(second)}`);
    } finally {
      controller.abort();
    }
  });
});
