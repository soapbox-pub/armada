import { afterEach, describe, expect, it, vi } from "vitest";

import { ignoreEcho, subscribeEphemeral } from "@/concord/lib/ephemeralSub";
import { emitRelayReopened } from "@/lib/relayReopen";

import type { NostrEvent } from "@nostrify/nostrify";

/** A relay whose live tail yields what the test pushes into it. */
function fakeRelay() {
  const queue: unknown[][] = [];
  let wake: (() => void) | undefined;
  const nostr = {
    relay: () => ({
      async *req(_filters: unknown, opts?: { signal?: AbortSignal }) {
        while (!opts?.signal?.aborted) {
          if (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
          while (queue.length > 0) yield queue.shift()!;
        }
      },
    }),
  };
  return {
    nostr,
    push(event: Partial<NostrEvent>) {
      queue.push(["EVENT", "sub", event]);
      wake?.();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("subscribeEphemeral", () => {
  afterEach(() => vi.useRealTimers());

  it("drops the echo of a wrap this client published, delivering the rest", async () => {
    vi.useFakeTimers();
    const relay = fakeRelay();
    const handler = vi.fn();
    const unsub = subscribeEphemeral(relay.nostr, "wss://echo.test", "stream", handler);
    await vi.advanceTimersByTimeAsync(60);
    vi.useRealTimers();

    ignoreEcho("mine");
    relay.push({ id: "mine", pubkey: "stream" });
    relay.push({ id: "theirs", pubkey: "stream" });
    await settle();

    expect(handler.mock.calls.map(([event]) => event.id)).toEqual(["theirs"]);
    unsub();
  });

  it("asks again when the relay ends the REQ, and the new one delivers", async () => {
    vi.useFakeTimers();
    let reqs = 0;
    let closeFirst: (() => void) | undefined;
    let deliver: ((event: Partial<NostrEvent>) => void) | undefined;
    const nostr = {
      relay: () => ({
        async *req(_filters: unknown, opts?: { signal?: AbortSignal }) {
          reqs++;
          if (reqs === 1) {
            // CLOSED auth-required: NRelay1's generator just returns.
            await new Promise<void>((resolve) => (closeFirst = resolve));
            return;
          }
          yield ["EOSE", "sub"];
          while (!opts?.signal?.aborted) {
            const event = await new Promise<Partial<NostrEvent>>((resolve) => (deliver = resolve));
            yield ["EVENT", "sub", event];
          }
        },
      }),
    };
    const handler = vi.fn();
    const unsub = subscribeEphemeral(nostr, "wss://closing.test", "stream", handler);
    await vi.advanceTimersByTimeAsync(60);
    expect(reqs).toBe(1);

    closeFirst!();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(reqs).toBe(2);

    deliver!({ id: "heartbeat", pubkey: "stream" });
    await vi.advanceTimersByTimeAsync(0);
    expect(handler.mock.calls.map(([event]) => event.id)).toEqual(["heartbeat"]);
    unsub();
    await vi.advanceTimersByTimeAsync(60);
  });

  it("backs off from a relay that answers each REQ with EOSE and then ends it", async () => {
    vi.useFakeTimers();
    let reqs = 0;
    const nostr = {
      relay: () => ({
        async *req() {
          reqs++;
          yield ["EOSE", "sub"];
        },
      }),
    };
    const unsub = subscribeEphemeral(nostr, "wss://refusing.test", "stream", vi.fn());
    await vi.advanceTimersByTimeAsync(120_000);
    // 1, 2, 4, 8, 16 then every 30 s, rather than one a second.
    expect(reqs).toBeGreaterThan(5);
    expect(reqs).toBeLessThan(10);
    unsub();
    await vi.advanceTimersByTimeAsync(60);
  });

  it("sends the REQ again when its relay's socket reopens", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const nostr = {
      relay: () => ({
        async *req(_filters: unknown, opts?: { signal?: AbortSignal }) {
          signals.push(opts!.signal!);
          await new Promise<void>((resolve) => opts!.signal!.addEventListener("abort", () => resolve()));
          yield* [];
        },
      }),
    };
    const unsub = subscribeEphemeral(nostr, "wss://reopen.test/", "stream", vi.fn());
    await vi.advanceTimersByTimeAsync(60);
    expect(signals).toHaveLength(1);

    emitRelayReopened("wss://reopen.test");
    await vi.advanceTimersByTimeAsync(60);
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    unsub();
    await vi.advanceTimersByTimeAsync(60);
    expect(signals[1].aborted).toBe(true);
  });
});
