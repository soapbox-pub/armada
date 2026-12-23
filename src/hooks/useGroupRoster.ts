import { useNostr } from "@nostrify/react";
import { useQuery } from "@tanstack/react-query";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import {
  KIND_GROUP_ADMINS,
  KIND_GROUP_MEMBERS,
  KIND_JOIN_REQUEST,
  KIND_LEAVE_REQUEST,
  KIND_PUT_USER,
  KIND_REMOVE_USER,
  parseGroupAdmins,
  parseGroupMembers,
} from "@/lib/nip29";
import { type JoinRequest, membershipEntries, pendingJoinRequests } from "@/lib/nip29Channels";

import type { MembershipTimelineEntry } from "@/components/chat/channelTimeline";
import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

const TIMEOUT_MS = 8_000;
const NO_REQUESTS: JoinRequest[] = [];
const NO_ENTRIES: MembershipTimelineEntry[] = [];

/** The newest event per `d`: a relay may still serve a superseded one. */
function newestByGroup(events: NostrEvent[]): Map<string, NostrEvent> {
  const out = new Map<string, NostrEvent>();
  for (const event of events) {
    const id = event.tags.find(([n]) => n === "d")?.[1];
    if (id && (out.get(id)?.created_at ?? -1) < event.created_at) out.set(id, event);
  }
  return out;
}

/**
 * Unanswered join requests (kind 9021) in every group of a relay this account is an
 * admin of. A relay refuses most requests outright; these are the ones it left for a person.
 */
export function useJoinRequests(relayUrl: string | undefined, enabled = true): JoinRequest[] {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const self = user?.pubkey;
  const { data } = useQuery({
    queryKey: ["nip29", "join-requests", relayUrl, self],
    queryFn: async ({ signal }) => {
      const query = (filters: NostrFilter[]) => nostr.relay(relayUrl!).query(
        filters,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) },
      );
      const adminLists = newestByGroup(await query([{ kinds: [KIND_GROUP_ADMINS], "#p": [self!], limit: 500 }]));
      const ids = [...adminLists]
        .filter(([, event]) => parseGroupAdmins(event).some((a) => a.pubkey === self))
        .map(([id]) => id);
      if (ids.length === 0) return NO_REQUESTS;
      const requests = await query([{ kinds: [KIND_JOIN_REQUEST], "#h": ids, limit: 200 }]);
      if (requests.length === 0) return NO_REQUESTS;
      const askers = [...new Set(requests.map((e) => e.pubkey))];
      const answers = await query([
        { kinds: [KIND_PUT_USER, KIND_REMOVE_USER], "#h": ids, "#p": askers, limit: 500 },
        { kinds: [KIND_LEAVE_REQUEST], "#h": ids, authors: askers, limit: 500 },
        { kinds: [KIND_GROUP_MEMBERS], "#d": ids },
      ]);
      const members = new Map(
        [...newestByGroup(answers.filter((e) => e.kind === KIND_GROUP_MEMBERS))]
          .map(([id, event]) => [id, new Set(parseGroupMembers(event))]),
      );
      return pendingJoinRequests(
        requests,
        answers.filter((e) => e.kind !== KIND_GROUP_MEMBERS),
        (groupId, pubkey) => members.get(groupId)?.has(pubkey) ?? false,
      );
    },
    enabled: Boolean(relayUrl && self && enabled),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });
  return data ?? NO_REQUESTS;
}

/** The group's recent joins, departures and role changes, as timeline notices. */
export function useMembershipLog(relayUrl: string, groupId: string): MembershipTimelineEntry[] {
  const { nostr } = useNostr();
  const { data } = useQuery({
    queryKey: ["nip29", "membership-log", relayUrl, groupId],
    queryFn: async ({ signal }) => membershipEntries(await nostr.relay(relayUrl).query(
      [{ kinds: [KIND_PUT_USER, KIND_REMOVE_USER, KIND_LEAVE_REQUEST], "#h": [groupId], limit: 200 }],
      { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) },
    )),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });
  return data ?? NO_ENTRIES;
}
