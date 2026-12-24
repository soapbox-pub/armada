import { useNostr } from "@nostrify/react";
import { useEffect, useMemo, useRef } from "react";

import { KIND_COMMENT, KIND_THREAD } from "@/lib/nip29";
import { normalizeRelayUrl } from "@/lib/platform";
import { nowSecs } from "@/lib/relayClock";

import type { NostrEvent } from "@nostrify/nostrify";

const RETRY_MS = 15_000;
/** Reads ended unanswered in a row before a relay is taken to serve no such filter. */
const REFUSALS = 4;

/**
 * Live comments addressed to `self` on NIP-7D threads, which Flotilla starts in no group by
 * default ("General"), out of reach of the wire's `#h` filters. A subscription of its own,
 * since relay29 refuses a filter naming no group and would close the wire's REQ with it.
 */
export function useGeneralThreadsWire(
  groups: ReadonlyArray<{ relay: string; buzz?: boolean }>,
  self: string | undefined,
  onEvent: (event: NostrEvent, relay: string) => void,
): void {
  const { nostr } = useNostr();
  const sink = useRef(onEvent);
  sink.current = onEvent;
  const relaysKey = useMemo(() => {
    const relays = groups.flatMap((g) => (g.buzz ? [] : [normalizeRelayUrl(g.relay)]));
    return [...new Set(relays.filter((url): url is string => Boolean(url)))].sort().join(",");
  }, [groups]);

  useEffect(() => {
    if (!self || !relaysKey) return;
    const controller = new AbortController();
    const { signal } = controller;
    const follow = async (relay: string) => {
      let refused = 0;
      while (!signal.aborted && refused < REFUSALS) {
        refused++; // until it answers: `req` ends silently at CLOSED
        const comments = { kinds: [KIND_COMMENT], "#K": [String(KIND_THREAD)], since: nowSecs() };
        try {
          for await (const msg of nostr.relay(relay).req(
            // `P`: Nostrord names the thread's author nowhere else.
            [{ ...comments, "#p": [self] }, { ...comments, "#P": [self] }],
            { signal },
          )) {
            if (msg[0] === "EVENT") sink.current(msg[2] as NostrEvent, relay);
            else if (msg[0] === "EOSE") refused = 0;
          }
        } catch {
          // The socket went, or this was aborted.
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS * Math.max(1, refused)));
      }
    };
    for (const relay of relaysKey.split(",")) void follow(relay);
    return () => controller.abort();
  }, [nostr, self, relaysKey]);
}
