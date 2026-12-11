/**
 * NIP-77 reconciliation through the real VerifiedRelay, NRelay1 and websocket-ts, over a
 * socket that answers as a relay would: `NEG-OPEN` and each `NEG-MSG` reconciled against
 * the events it stores (`negentropyRelay`).
 */
import { matchFilters, type Filter } from "nostr-tools/filter";
import { getEventHash, type NostrEvent } from "nostr-tools/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { negentropyRelay } from "@/test/negentropyRelay";

import { VerifiedRelay } from "./verifiedRelay";
import { ecVerifyBatch as inlineEcVerify } from "./verifyPool";

/** A browser WebSocket that reconciles as a NIP-77 relay holding `stored`, or refuses to. */
class NegSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: NegSocket[] = [];
  static stored: NostrEvent[] = [];
  static refuse = false;
  /** A NOTICE sent on each NEG-OPEN, which is then answered unless the NOTICE names NEG-OPEN. */
  static notice: string | undefined;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  /** Frames this socket was sent, by type. */
  readonly sent: string[] = [];
  private readonly negs = new Map<string, ReturnType<typeof negentropyRelay>>();
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(readonly url: string) {
    NegSocket.all.push(this);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  send(data: string): void {
    const msg = JSON.parse(data) as [string, string, ...unknown[]];
    this.sent.push(msg[0]);
    if (msg[0] === "NEG-OPEN") {
      if (NegSocket.notice !== undefined) this.emit(["NOTICE", NegSocket.notice]);
      if (NegSocket.notice?.includes("NEG-OPEN")) return;
      if (NegSocket.refuse) return this.emit(["NEG-ERR", msg[1], "blocked: this relay doesn't reconcile"]);
      this.negs.set(msg[1], negentropyRelay(NegSocket.stored.filter((e) => matchFilters([msg[2] as Filter], e))));
      this.answer(msg[1], msg[3] as string);
    } else if (msg[0] === "NEG-MSG") this.answer(msg[1], msg[2] as string);
    else if (msg[0] === "NEG-CLOSE") this.negs.delete(msg[1]);
  }

  /** The relay's reply to one client message. */
  private answer(id: string, query: string): void {
    const reply = this.negs.get(id)!.reconcile(query);
    queueMicrotask(() => this.emit(["NEG-MSG", id, reply]));
  }

  close(): void {
    this.readyState = NegSocket.CLOSED;
  }

  open(): void {
    this.readyState = NegSocket.OPEN;
    this.fire("open", { type: "open" });
  }

  emit(msg: unknown[]): void {
    this.fire("message", { type: "message", data: JSON.stringify(msg) });
  }

  private fire(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }
}

const PK = "a".repeat(64);

/** A gift wrap by `PK` dated `at`. */
function wrap(at: number, n: number): NostrEvent {
  const event = { kind: 1059, pubkey: PK, created_at: at, tags: [], content: `wrap ${n}` };
  return { ...event, id: getEventHash(event), sig: "00".repeat(64) };
}

const filter = { kinds: [1059], authors: [PK] };

describe("VerifiedRelay.negentropy (NIP-77)", () => {
  let relay: VerifiedRelay;

  beforeEach(() => {
    NegSocket.all = [];
    NegSocket.refuse = false;
    NegSocket.notice = undefined;
    vi.stubGlobal("WebSocket", NegSocket);
    relay = new VerifiedRelay("wss://relay.test", { idleTimeout: false, skipVerify: (e) => e.kind === 1059, ecVerify: inlineEcVerify });
  });

  afterEach(() => {
    void relay.close();
    vi.unstubAllGlobals();
  });

  it("names what the relay holds that this device lacks, and what it holds that the relay lacks", async () => {
    const plane = Array.from({ length: 300 }, (_, i) => wrap(10_000 + i, i));
    const ours = [...plane.slice(100), ...Array.from({ length: 5 }, (_, i) => wrap(20_000 + i, 1_000 + i))];
    NegSocket.stored = plane;
    const result = relay.negentropy(filter, ours.map((e) => ({ id: e.id, at: e.created_at })));
    await vi.waitFor(() => expect(NegSocket.all.length).toBe(1));
    NegSocket.all[0].open();
    const { need, have } = await result;
    expect(new Set(need)).toEqual(new Set(plane.slice(0, 100).map((e) => e.id)));
    expect(new Set(have)).toEqual(new Set(ours.slice(200).map((e) => e.id)));
    // Each exchange ends with the client's NEG-CLOSE.
    expect(NegSocket.all[0].sent.filter((t) => t === "NEG-OPEN")).toHaveLength(1);
    expect(NegSocket.all[0].sent.at(-1)).toBe("NEG-CLOSE");
  });

  it("reconciles sets too large for one frame over several rounds", async () => {
    const plane = Array.from({ length: 20_000 }, (_, i) => wrap(100_000 + i, i));
    NegSocket.stored = plane;
    // Every fourth wrap is missing here.
    const ours = plane.filter((_, i) => i % 4 !== 0);
    const result = relay.negentropy(filter, ours.map((e) => ({ id: e.id, at: e.created_at })));
    await vi.waitFor(() => expect(NegSocket.all.length).toBe(1));
    NegSocket.all[0].open();
    const { need, have } = await result;
    expect(need).toHaveLength(5_000);
    expect(have).toEqual([]);
    expect(NegSocket.all[0].sent.filter((t) => t === "NEG-MSG").length).toBeGreaterThan(0);
  }, 30_000);

  it("rejects when the relay won't reconcile, so the caller reads by pages", async () => {
    NegSocket.refuse = true;
    NegSocket.stored = [wrap(1, 1)];
    const result = relay.negentropy(filter, []);
    await vi.waitFor(() => expect(NegSocket.all.length).toBe(1));
    NegSocket.all[0].open();
    await expect(result).rejects.toThrow(/doesn't reconcile/);
  });

  it("rejects at once when a relay without NIP-77 says so in a NOTICE, and not for another NOTICE", async () => {
    NegSocket.stored = [wrap(1, 1)];
    NegSocket.notice = "rate-limited: slow down";
    const answered = relay.negentropy(filter, []);
    await vi.waitFor(() => expect(NegSocket.all.length).toBe(1));
    NegSocket.all[0].open();
    expect((await answered).need).toHaveLength(1);
    NegSocket.notice = "ERROR: unknown message type NEG-OPEN";
    await expect(relay.negentropy(filter, [])).rejects.toThrow(/unknown message type/);
  });

  it("rejects soon after its connection is lost, rather than waiting out the answer", async () => {
    const result = relay.negentropy(filter, [], { idleMs: 60_000 });
    const failed = expect(result).rejects.toThrow(/connection lost/);
    await vi.waitFor(() => expect(NegSocket.all.length).toBe(1));
    const sock = NegSocket.all[0];
    sock.send = (data: string) => {
      sock.sent.push((JSON.parse(data) as string[])[0]);
      vi.spyOn(relay, "connected").mockReturnValue(false);
    };
    sock.open();
    await failed;
  });

  it("rejects when the relay never answers", async () => {
    vi.useFakeTimers();
    try {
      NegSocket.stored = [];
      const result = relay.negentropy(filter, [], { idleMs: 1_000 });
      const failed = expect(result).rejects.toThrow(/no answer|didn't open/);
      await vi.advanceTimersByTimeAsync(50);
      // The socket opens, but no NEG-MSG ever comes back.
      NegSocket.all[0].open();
      const sock = NegSocket.all[0];
      sock.send = (data: string) => void sock.sent.push((JSON.parse(data) as string[])[0]);
      await vi.advanceTimersByTimeAsync(2_000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });
});
