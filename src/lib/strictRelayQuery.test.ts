import { describe, expect, it } from "vitest";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { NostrRelayCLOSED, NostrRelayEOSE, NostrRelayEVENT } from "@nostrify/types";

import { queryRelayStrict, RelaySubscriptionClosedError, type ReqRelay } from "./strictRelayQuery";

type Msg = NostrRelayEVENT | NostrRelayEOSE | NostrRelayCLOSED;

function event(n: number): NostrEvent {
  return {
    id: n.toString(16).padStart(64, "0"),
    pubkey: "a".repeat(64),
    kind: 1,
    created_at: n,
    content: "",
    tags: [],
    sig: "b".repeat(128),
  };
}

/** A relay whose `req` yields `msgs` and then ends — as NRelay1.req does at CLOSED. */
function relayYielding(msgs: Msg[]): ReqRelay & { reqs: number } {
  const relay = {
    reqs: 0,
    async *req(_filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
      relay.reqs++;
      for (const msg of msgs) {
        opts?.signal?.throwIfAborted();
        // NRelay1.req never yields CLOSED: it ends the stream there.
        if (msg[0] === "CLOSED") return;
        yield msg;
      }
    },
  };
  return relay;
}

describe("queryRelayStrict", () => {
  it("returns the stored events up to EOSE", async () => {
    const relay = relayYielding([["EVENT", "s", event(1)], ["EVENT", "s", event(2)], ["EOSE", "s"]]);
    expect(await queryRelayStrict(relay, [{ kinds: [1] }])).toEqual([event(1), event(2)]);
  });

  it("resolves an empty answer that ended in EOSE", async () => {
    expect(await queryRelayStrict(relayYielding([["EOSE", "s"]]), [{ kinds: [1] }])).toEqual([]);
  });

  it("rejects when the relay CLOSED the subscription instead of answering", async () => {
    const relay = relayYielding([["CLOSED", "s", "auth-required: authenticate first"]]);
    await expect(queryRelayStrict(relay, [{ kinds: [1] }])).rejects.toBeInstanceOf(RelaySubscriptionClosedError);
  });

  it("rejects a CLOSED that arrives after some events, since the answer is partial", async () => {
    const relay = relayYielding([["EVENT", "s", event(1)], ["CLOSED", "s", "rate-limited: slow down"]]);
    await expect(queryRelayStrict(relay, [{ kinds: [1] }])).rejects.toBeInstanceOf(RelaySubscriptionClosedError);
  });

  it("treats reaching the combined limit as a complete answer", async () => {
    const relay = relayYielding([["EVENT", "s", event(1)], ["EVENT", "s", event(2)], ["CLOSED", "s", "x"]]);
    expect(await queryRelayStrict(relay, [{ kinds: [1], limit: 1 }, { kinds: [2], limit: 1 }]))
      .toEqual([event(1), event(2)]);
  });

  it("deduplicates an event matched by two filters", async () => {
    const relay = relayYielding([["EVENT", "s", event(1)], ["EVENT", "s", event(1)], ["EOSE", "s"]]);
    expect(await queryRelayStrict(relay, [{ kinds: [1] }, { ids: [event(1).id] }])).toEqual([event(1)]);
  });

  it("does not open a subscription for a filter set that can match nothing", async () => {
    const relay = relayYielding([["EOSE", "s"]]);
    expect(await queryRelayStrict(relay, [{ ids: [] }])).toEqual([]);
    expect(relay.reqs).toBe(0);
  });

  /** A relay answering one message every `gapMs`, or going silent before `stallAt`. */
  function relayPaced(msgs: Msg[], gapMs: number, stallAt = Infinity): ReqRelay {
    return {
      async *req(_filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
        for (const [i, msg] of msgs.entries()) {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, i >= stallAt ? 1e9 : gapMs);
            opts?.signal?.addEventListener("abort", () => (clearTimeout(t), reject(opts.signal!.reason)), { once: true });
          });
          yield msg;
        }
      },
    };
  }

  it("with idleMs, waits out a slow answer that keeps arriving", async () => {
    const msgs: Msg[] = [1, 2, 3, 4, 5].map((n) => ["EVENT", "s", event(n)] as Msg);
    // 6 messages 30 ms apart: 180 ms in all, never 50 ms without one.
    const relay = relayPaced([...msgs, ["EOSE", "s"]], 30);
    expect(await queryRelayStrict(relay, [{ kinds: [1] }], { idleMs: 50 })).toHaveLength(5);
  });

  /** {@link relayPaced}, its first message only after `firstDelayMs` (its turn in a queue). */
  function relayQueued(msgs: Msg[], firstDelayMs: number, gapMs: number, stallAt = Infinity): ReqRelay {
    return {
      async *req(_filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
        for (const [i, msg] of msgs.entries()) {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, i >= stallAt ? 1e9 : i === 0 ? firstDelayMs : gapMs);
            opts?.signal?.addEventListener("abort", () => (clearTimeout(t), reject(opts.signal!.reason)), { once: true });
          });
          yield msg;
        }
      },
    };
  }

  it("with firstMs, waits longer for the first message than for the gaps after it", async () => {
    const msgs: Msg[] = [["EVENT", "s", event(1)], ["EVENT", "s", event(2)], ["EOSE", "s"]];
    expect(await queryRelayStrict(relayQueued(msgs, 120, 10), [{ kinds: [1] }], { idleMs: 50, firstMs: 300 })).toHaveLength(2);
    await expect(queryRelayStrict(relayQueued(msgs, 120, 10), [{ kinds: [1] }], { idleMs: 50 })).rejects.toMatchObject({ name: "TimeoutError" });
    // Once it has answered, a silence past idleMs is still a stall.
    await expect(queryRelayStrict(relayQueued(msgs, 20, 10, 1), [{ kinds: [1] }], { idleMs: 50, firstMs: 300 })).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("waits out silence while the connection is open, before its first message and after it", async () => {
    const msgs: Msg[] = [["EVENT", "s", event(1)], ["EVENT", "s", event(2)], ["EOSE", "s"]];
    const open = () => true;
    expect(await queryRelayStrict({ ...relayQueued(msgs, 200, 10), connected: open }, [{ kinds: [1] }], { idleMs: 50 })).toHaveLength(2);
    // A gap of 150 ms mid-answer, three idle periods.
    const gap: ReqRelay = {
      async *req(_filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
        for (const [i, msg] of msgs.entries()) {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, i === 1 ? 150 : 5);
            opts?.signal?.addEventListener("abort", () => (clearTimeout(t), reject(opts.signal!.reason)), { once: true });
          });
          yield msg;
        }
      },
      connected: open,
    };
    expect(await queryRelayStrict(gap, [{ kinds: [1] }], { idleMs: 50 })).toHaveLength(2);
  });

  it("gives up on silence once the connection is down, and is still bounded by its signal while it is open", async () => {
    const msgs: Msg[] = [["EVENT", "s", event(1)], ["EOSE", "s"]];
    await expect(queryRelayStrict({ ...relayQueued(msgs, 1e6, 10), connected: () => false }, [{ kinds: [1] }], { idleMs: 50 }))
      .rejects.toMatchObject({ name: "TimeoutError" });
    await expect(queryRelayStrict({ ...relayQueued(msgs, 1e6, 10), connected: () => true }, [{ kinds: [1] }], { idleMs: 50, signal: AbortSignal.timeout(200) }))
      .rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("with idleMs, gives up on a relay gone silent", async () => {
    const relay = relayPaced([["EVENT", "s", event(1)], ["EVENT", "s", event(2)], ["EOSE", "s"]], 5, 1);
    await expect(queryRelayStrict(relay, [{ kinds: [1] }], { idleMs: 50 })).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("rejects with the abort, not as CLOSED, when the signal fires", async () => {
    const controller = new AbortController();
    controller.abort();
    const relay = relayYielding([["EVENT", "s", event(1)], ["EOSE", "s"]]);
    await expect(queryRelayStrict(relay, [{ kinds: [1] }], { signal: controller.signal }))
      .rejects.not.toBeInstanceOf(RelaySubscriptionClosedError);
  });
});
