import { useNostr } from "@nostrify/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { NostrEvent } from "@nostrify/nostrify";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { KIND_RELAY_INVITE, KIND_RELAY_JOIN } from "@/lib/nip29";
import { relayAuthHandshake, settledOrAborted } from "@/lib/relayAuthSettled";
import { nowSecs } from "@/lib/relayClock";
import { signAs } from "@/lib/signedEvent";

/** NIP-01 refusal prefix; some relays prefix it (`ERROR: auth-required:`). */
const AUTH_REQUIRED = /(^|\s)auth-required:/i;

/**
 * Publish a relay join. The relay challenges on connect and refuses an EVENT sent ahead of
 * AUTH; that EVENT is not re-sent for us, so ask again once the handshake has settled.
 */
async function publishJoin(
  relay: { event(event: NostrEvent, opts: { signal: AbortSignal }): Promise<void> },
  event: NostrEvent,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await relay.event(event, { signal: AbortSignal.timeout(8000) });
      return;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (attempt >= 2 || !AUTH_REQUIRED.test(reason)) throw error;
      const handshake = relayAuthHandshake(relay);
      await (handshake
        ? settledOrAborted(handshake, AbortSignal.timeout(15_000))
        : new Promise((resolve) => setTimeout(resolve, 1_000))
      ).catch(() => undefined);
    }
  }
}

/**
 * Relay-level membership for community relays (zooid/Coracle, behind Flotilla/Soapbox), which
 * gate everything on relay membership. Join = ephemeral kind 28934 with a `claim` minted as kind
 * 28935 (see zooid `ValidateJoinRequest`, Flotilla `attemptRelayAccess`). Speculative and never
 * throws: the NIP-29 group join is the source of truth.
 */

/** Supporting relays issue one kind 28935 per authed pubkey; undefined if none is issued. */
export function useRelayClaim() {
  const { nostr } = useNostr();

  return useMutation({
    mutationFn: async (relayUrl: string): Promise<string | undefined> => {
      try {
        const events = await nostr.relay(relayUrl).query(
          [{ kinds: [KIND_RELAY_INVITE], limit: 1 }],
          { signal: AbortSignal.timeout(6000) },
        );
        const claim = events[0]?.tags.find(([n]) => n === "claim")?.[1];
        return claim || undefined;
      } catch {
        return undefined;
      }
    },
  });
}

/**
 * Best-effort, never throws; non-supporting relays reject the unknown kind (e.g. relay29 for
 * lacking `h`).
 */
export function useJoinRelay() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({ relayUrl, claim }: { relayUrl: string; claim?: string }) => {
      if (!user) return;

      const tags: string[][] = [];
      if (claim) tags.push(["claim", claim]);

      try {
        const event = await signAs(user.signer, user.pubkey, {
          kind: KIND_RELAY_JOIN,
          content: "",
          tags,
          created_at: nowSecs(),
        });
        await publishJoin(nostr.relay(relayUrl), event);
      } catch {
        // Best-effort: any failure (unsupported kind, timeout, h-tag policy,
        // bad claim) is non-fatal here. The group join reports the real outcome.
      }
    },
  });
}

/** NIP-43: the relay takes join requests (kind 28934), so membership is asked for, not assumed. */
export function relayTakesJoinRequests(info: { supported_nips?: number[] } | undefined): boolean {
  return Boolean(info?.supported_nips?.includes(43));
}

/**
 * Join a NIP-43 relay as the user asked to (adding the server, or its Join button), then
 * re-read its channels: a read the relay refused before the join was cached as empty.
 * Throws the relay's refusal, so the caller can show it.
 */
export function useJoinRelaySpace() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ relayUrl, claim }: { relayUrl: string; claim?: string }) => {
      if (!user) throw new Error("Not logged in");
      const event = await signAs(user.signer, user.pubkey, {
        kind: KIND_RELAY_JOIN,
        content: "",
        tags: claim ? [["claim", claim]] : [],
        created_at: nowSecs(),
      });
      await publishJoin(nostr.relay(relayUrl), event);
    },
    onSettled: (_data, _error, { relayUrl }) => {
      // "all": the list may be held by no mounted view yet, and it never refetches on mount.
      void queryClient.invalidateQueries({ queryKey: ["nip29", "groups", relayUrl], refetchType: "all" });
    },
  });
}
