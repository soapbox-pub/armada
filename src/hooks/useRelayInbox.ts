import { useNostr } from "@nostrify/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useEventStore } from "@/hooks/useEventStore";
import { withoutDeleted } from "@/hooks/useGroupDeletes";
import { useMutedPubkeys } from "@/hooks/useMuteList";
import { useReadState } from "@/hooks/useReadState";
import { BUZZ_UNREAD_KINDS } from "@/buzz/kinds";
import { KIND_COMMENT, KIND_DELETE_EVENT, NIP29_TIMELINE_KINDS } from "@/lib/nip29";
import { nip29ReadStamp } from "@/lib/nip29Read";
import { nip29AddressedTo, nip29ThreadRootOf } from "@/lib/nip29Threads";
import { useWireScopes } from "@/wire/useWireScopes";

import type { NostrRumor } from "@/lib/nostrRumor";
import type { NostrFilter } from "@nostrify/nostrify";

/**
 * Kinds that can @-mention you in a group: NIP-29 chat, threads, polls, NIP-22 comments, and the Buzz
 * "new content" set.
 */
const MENTION_KINDS = [
  ...new Set([...NIP29_TIMELINE_KINDS, KIND_COMMENT, ...BUZZ_UNREAD_KINDS]),
];

const SCAN_LIMIT = 200;

export interface InboxItem {
  event: NostrRumor;
  /** The group (`h` tag) the event belongs to; "" for a comment on a thread in none. */
  groupId: string;
  /** Not yet read past in its channel or its thread. */
  unread: boolean;
}

export interface RelayInbox {
  items: InboxItem[];
  unreadCount: number;
}

const NO_ADMINS: ReadonlySet<string> = new Set();
const EMPTY: RelayInbox = { items: [], unreadCount: 0 };

/**
 * Server "inbox": messages across a relay's groups that `#p`-tag the user. From the store plus a
 * throttled relay top-up; unread until read past in the channel (`useReadState`).
 */
export function useRelayInbox(
  relayUrl: string | undefined,
  groupIds: string[],
): RelayInbox {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutedPubkeys } = useMutedPubkeys();
  const { readState } = useReadState();
  const eventStore = useEventStore();
  const queryClient = useQueryClient();

  const idsKey = useMemo(() => [...groupIds].sort().join(","), [groupIds]);

  const queryKey = useMemo(
    () => ["nip29", "inbox", relayUrl, idsKey, user?.pubkey] as const,
    [relayUrl, idsKey, user?.pubkey],
  );

  const { data: mentions } = useQuery<NostrRumor[]>({
    queryKey,
    queryFn: async ({ signal }) => {
      const store = await eventStore;
      const ids = idsKey ? idsKey.split(",") : [];
      const mine: NostrFilter[] = [
        { kinds: MENTION_KINDS, "#p": [user!.pubkey], limit: SCAN_LIMIT },
        // Nostrord names a thread's author in `P` alone.
        { kinds: [KIND_COMMENT], "#P": [user!.pubkey], limit: SCAN_LIMIT },
      ];
      const inGroups = mine.map((filter) => ({ ...filter, "#h": ids }));
      const [cached, deletes] = await Promise.all([
        store.query(inGroups, { relay: relayUrl }),
        store.query([{ kinds: [KIND_DELETE_EVENT], "#h": ids, limit: SCAN_LIMIT }], { relay: relayUrl }),
      ]);

      // Best-effort top-up for mentions older than the wire's live window. Asked with and without
      // the groups: relay29 answers no filter that names none, and a "General" comment is in none.
      const byId = new Map(cached.map((ev) => [ev.id, ev]));
      const reads = [inGroups, mine].map((filters) =>
        nostr.relay(relayUrl!).query(filters, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) }));
      for (const read of await Promise.allSettled(reads)) {
        if (read.status === "fulfilled") for (const ev of read.value) byId.set(ev.id, ev);
      }
      return withoutDeleted([...byId.values()], deletes, NO_ADMINS);
    },
    enabled: Boolean(relayUrl && groupIds.length > 0 && user),
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  useWireScopes((scopes) => {
    if (!idsKey) return;
    // "" rings for a comment on a thread in no group.
    for (const id of ["", ...idsKey.split(",")]) {
      if (scopes.has(`nip29:${id}`)) {
        void queryClient.invalidateQueries({ queryKey });
        return;
      }
    }
  });

  return useMemo(() => {
    if (!relayUrl || !user) return EMPTY;
    const groupSet = new Set(groupIds);
    const items: InboxItem[] = [];
    let unreadCount = 0;

    for (const event of mentions ?? []) {
      if (event.pubkey === user.pubkey) continue; // your own message isn't inbox
      // Filtered here so the unread badge agrees with the list.
      if (mutedPubkeys.has(event.pubkey)) continue;
      const h = event.tags.find(([n]) => n === "h")?.[1] ?? "";
      if (h ? !groupSet.has(h) : !nip29ThreadRootOf(event)) continue;
      if (!nip29AddressedTo(event, user.pubkey)) continue;

      const unread = event.created_at > nip29ReadStamp(readState, relayUrl, h, event);
      if (unread) unreadCount++;
      items.push({ event, groupId: h, unread });
    }

    items.sort((a, b) => b.event.created_at - a.event.created_at);
    return { items, unreadCount };
  }, [relayUrl, user, mentions, readState, groupIds, mutedPubkeys]);
}
