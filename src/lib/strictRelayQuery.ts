/**
 * One-relay query that distinguishes "nothing stored" from "refused". NRelay1's
 * `req()` ends silently at CLOSED (auth-required, rate-limited…), so
 * `query()` resolves `[]` as if empty. A stream ending without EOSE or a throw
 * was CLOSED, so this rejects.
 */

import type { NostrEvent, NostrFilter, NostrRelayCLOSED, NostrRelayEOSE, NostrRelayEVENT } from "@nostrify/types";
import { getFilterLimit } from "nostr-tools";

export interface ReqRelay {
  req(
    filters: NostrFilter[],
    opts?: { signal?: AbortSignal },
  ): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE | NostrRelayCLOSED>;
  /** Whether the connection to the relay is open now. */
  connected?(): boolean;
}

export class RelaySubscriptionClosedError extends Error {
  /** @param reason The relay's CLOSED message, where it sent one. */
  constructor(reason?: string) {
    super(`Relay closed the subscription before EOSE${reason ? `: ${reason}` : ""}`);
    this.name = "RelaySubscriptionClosedError";
  }
}

/**
 * Like `NRelay1.query()`, but rejects with {@link RelaySubscriptionClosedError}
 * on CLOSED. Deduplicated by id, in arrival order.
 */
export async function queryRelayStrict(
  relay: ReqRelay,
  filters: NostrFilter[],
  opts?: {
    signal?: AbortSignal;
    /**
     * Give up after this long with nothing from the relay while its connection is down,
     * rather than after a fixed total. While it is open (`relay.connected()`), silence is
     * not given up on: relays answer a connection's REQs in order and read a CLOSE only
     * after what is ahead of it, so the answer arrives anyway and is only asked for again,
     * and a phone's socket can hear nothing for minutes mid-answer. `signal` bounds it.
     */
    idleMs?: number;
    /** With `idleMs`: the least the first message is waited for. Defaults to `idleMs`. */
    firstMs?: number;
    /** Each event as it arrives. */
    onEvent?: (event: NostrEvent) => void;
  },
): Promise<NostrEvent[]> {
  const limit = filters.reduce((sum, filter) => sum + getFilterLimit(filter), 0);
  if (limit === 0) return [];
  const idleMs = opts?.idleMs;
  const idle = idleMs !== undefined ? new AbortController() : undefined;
  const started = Date.now();
  const first = Math.max(idleMs ?? 0, opts?.firstMs ?? 0);
  let heard = started;
  let heardOwn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(check, ms);
  };
  const check = () => {
    const now = Date.now();
    const wait = heardOwn ? idleMs! : first;
    if (now - heard < wait) return arm(wait - (now - heard));
    if (relay.connected?.()) return arm(idleMs!);
    idle!.abort(new DOMException(`no answer in ${idleMs} ms`, "TimeoutError"));
  };
  const signal = idle ? (opts?.signal ? AbortSignal.any([opts.signal, idle.signal]) : idle.signal) : opts?.signal;
  const events = new Map<string, NostrEvent>();
  let answered = false;
  let closedFor: string | undefined;
  if (idle) arm(first);
  try {
    for await (const msg of relay.req(filters, { signal })) {
      heardOwn = true;
      heard = Date.now();
      if (msg[0] === "EOSE") {
        answered = true;
        break;
      }
      if (msg[0] === "CLOSED") {
        closedFor = msg[2];
        break;
      }
      if (msg[0] === "EVENT") {
        events.set(msg[2].id, msg[2]);
        opts?.onEvent?.(msg[2]);
      }
      // Reaching the combined limit counts as answered (as in NRelay1.query()).
      if (events.size >= limit) {
        answered = true;
        break;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  signal?.throwIfAborted();
  if (!answered) throw new RelaySubscriptionClosedError(closedFor);
  return [...events.values()];
}
