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
}

export class RelaySubscriptionClosedError extends Error {
  constructor() {
    super("Relay closed the subscription before EOSE");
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
     * Give up after this long with nothing from the relay, rather than after a fixed
     * total: a large page on a slow link is still arriving, a stalled one is not.
     */
    idleMs?: number;
  },
): Promise<NostrEvent[]> {
  const limit = filters.reduce((sum, filter) => sum + getFilterLimit(filter), 0);
  if (limit === 0) return [];
  const idle = opts?.idleMs !== undefined ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    if (!idle) return;
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new DOMException(`no answer in ${opts!.idleMs} ms`, "TimeoutError")), opts!.idleMs);
  };
  const signal = idle ? (opts?.signal ? AbortSignal.any([opts.signal, idle.signal]) : idle.signal) : opts?.signal;
  const events = new Map<string, NostrEvent>();
  let answered = false;
  touch();
  try {
    for await (const msg of relay.req(filters, { signal })) {
      touch();
      if (msg[0] === "EOSE") {
        answered = true;
        break;
      }
      if (msg[0] === "CLOSED") break;
      if (msg[0] === "EVENT") events.set(msg[2].id, msg[2]);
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
  if (!answered) throw new RelaySubscriptionClosedError();
  return [...events.values()];
}
