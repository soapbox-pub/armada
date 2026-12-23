import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

import { KIND_GROUP_METADATA, KIND_PUT_USER } from "@/lib/nip29";
import { nowSecs } from "@/lib/relayClock";

/** One live watch per (relay, account), however many components list that relay's channels. */
const watches = new Map<string, { refs: number; stop: () => void }>();

/** Debounce: a relay creating a channel writes its 39000-39003 in a burst. */
const SETTLE_MS = 1_500;

interface RelayReq {
  relay(url: string): {
    req(filters: NostrFilter[], opts: { signal: AbortSignal }): AsyncIterable<
      ["EVENT", string, NostrEvent] | ["EOSE", string] | ["CLOSED", string, string]
    >;
  };
}

/**
 * Tell `onChange` when `relayUrl`'s channel list may have changed: a group created or
 * edited (relay-signed kind 39000), or this account put into one (kind 9000, which is how
 * a closed or hidden channel it was added to becomes visible). Ref-counted; returns release.
 */
export function retainRelayGroupsWatch(
  nostr: RelayReq,
  relayUrl: string,
  relaySelf: string | undefined,
  selfPubkey: string | undefined,
  /** Bumped after the app was away: a socket left half-open then carries no events. */
  epoch: number,
  onChange: () => void,
): () => void {
  const key = `${relayUrl}\u0000${relaySelf ?? ""}\u0000${selfPubkey ?? ""}\u0000${epoch}`;
  const held = watches.get(key);
  if (held) {
    held.refs++;
  } else {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const since = nowSecs();
    const filters: NostrFilter[] = [
      { kinds: [KIND_GROUP_METADATA], ...(relaySelf ? { authors: [relaySelf] } : {}), since },
      ...(selfPubkey ? [{ kinds: [KIND_PUT_USER], "#p": [selfPubkey], since }] : []),
    ];
    // One REQ each: relay29 refuses a REQ whole for one filter it won't serve (`#p` with no group).
    for (const filter of filters) void (async () => {
      try {
        for await (const msg of nostr.relay(relayUrl).req([filter], { signal: controller.signal })) {
          if (msg[0] !== "EVENT") continue;
          if (timer !== undefined) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = undefined;
            if (!controller.signal.aborted) onChange();
          }, SETTLE_MS);
        }
      } catch {
        // Ended or aborted; the next mount (or resume) watches again.
      }
    })();
    watches.set(key, {
      refs: 1,
      stop: () => {
        controller.abort();
        if (timer !== undefined) clearTimeout(timer);
      },
    });
  }
  return () => {
    const w = watches.get(key);
    if (!w) return;
    if (--w.refs > 0) return;
    w.stop();
    watches.delete(key);
  };
}
