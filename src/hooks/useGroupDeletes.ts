import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { useEventStore } from "@/hooks/useEventStore";
import { KIND_DELETE, KIND_DELETE_EVENT, KIND_GROUP_ADMINS, parseGroupAdmins } from "@/lib/nip29";
import { STORE_READ } from "@/lib/storeQuery";
import { useWireScopes } from "@/wire/useWireScopes";

import type { NostrRumor } from "@/lib/nostrRumor";
import type { NostrFilter } from "@nostrify/nostrify";

/** What removes events from a group: NIP-09's own-event deletes and a moderator's 9005. */
export function groupDeletesFilter(groupId: string): NostrFilter {
  return { kinds: [KIND_DELETE, KIND_DELETE_EVENT], "#h": [groupId], limit: 500 };
}

/** Pubkeys in the newest 39001 this relay served, as `useGroup` reads the roster. */
export function groupAdmins(lists: NostrRumor[]): Set<string> {
  const newest = lists.reduce<NostrRumor | undefined>(
    (a, b) => (!a || b.created_at > a.created_at ? b : a),
    undefined,
  );
  return new Set(newest ? parseGroupAdmins(newest).map((a) => a.pubkey) : []);
}

/**
 * Whether `deletes` remove an event. A 9005 always does: the relay takes one only from
 * someone allowed to send it. A kind 5 does from the event's author (NIP-09) or a group
 * admin; any other member's is ignored, or it would hide others' messages.
 */
export function deletedBy(deletes: NostrRumor[], admins: ReadonlySet<string>): (e: { id: string; pubkey: string }) => boolean {
  const deleters = new Map<string, Set<string>>();
  const moderated = new Set<string>();
  for (const d of deletes) {
    for (const [n, v] of d.tags) {
      if (n !== "e" || !v) continue;
      if (d.kind === KIND_DELETE_EVENT) {
        moderated.add(v);
        continue;
      }
      let set = deleters.get(v);
      if (!set) deleters.set(v, (set = new Set()));
      set.add(d.pubkey);
    }
  }
  return (e) => {
    if (moderated.has(e.id)) return true;
    const by = deleters.get(e.id);
    return by !== undefined && (by.has(e.pubkey) || [...by].some((pk) => admins.has(pk)));
  };
}

export function withoutDeleted(events: NostrRumor[], deletes: NostrRumor[], admins: ReadonlySet<string>): NostrRumor[] {
  if (deletes.length === 0) return events;
  const gone = deletedBy(deletes, admins);
  const kept = events.filter((e) => !gone(e));
  return kept.length === events.length ? events : kept;
}

/** `buckets` without what a kind 5 deletes: its own author's events (NIP-09). */
export function dropDeleted(buckets: Map<string, NostrRumor[]>, deletion: NostrRumor): Map<string, NostrRumor[]> {
  const ids = new Set(deletion.tags.flatMap(([n, v]) => (n === "e" && v ? [v] : [])));
  const gone = (e: NostrRumor) => ids.has(e.id) && e.pubkey === deletion.pubkey;
  if (![...buckets.values()].some((list) => list.some(gone))) return buckets;
  return new Map([...buckets].map(([key, list]) => [key, list.some(gone) ? list.filter((e) => !gone(e)) : list]));
}

const NONE = () => false;

/** Groups already re-read for a ring: a channel mounts this hook three times, and each invalidation restarts the read. */
const rung = new WeakMap<ReadonlySet<string>, Set<string>>();

function firstForRing(scopes: ReadonlySet<string>, key: string): boolean {
  let keys = rung.get(scopes);
  if (!keys) rung.set(scopes, (keys = new Set()));
  if (keys.has(key)) return false;
  keys.add(key);
  return true;
}

/** The live {@link deletedBy} of one group: what someone else's client just removed goes from here too. */
export function useGroupDeletes(relayUrl: string | undefined, groupId: string | undefined) {
  const eventStore = useEventStore();
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["nip29", "deletes", relayUrl, groupId] as const, [relayUrl, groupId]);
  const { data } = useQuery({
    ...STORE_READ,
    queryKey,
    queryFn: async () => {
      const store = await eventStore;
      const [deletes, admins] = await Promise.all([
        store.query([groupDeletesFilter(groupId!)], { relay: relayUrl }),
        store.query([{ kinds: [KIND_GROUP_ADMINS], "#d": [groupId!] }], { relay: relayUrl }),
      ]);
      return { deletes, admins: [...groupAdmins(admins)].sort() };
    },
    enabled: Boolean(relayUrl && groupId),
    staleTime: 10_000,
  });
  useWireScopes((scopes) => {
    if (groupId && scopes.has(`nip29:${groupId}`) && firstForRing(scopes, `${relayUrl} ${groupId}`)) void queryClient.invalidateQueries({ queryKey });
  });
  return useMemo(() => (data && data.deletes.length > 0 ? deletedBy(data.deletes, new Set(data.admins)) : NONE), [data]);
}
