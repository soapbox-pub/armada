/**
 * The key and writer duties of every joined Community, in the background, as Vector
 * runs them on each follow (CORD-03 §1, §5): collecting the keys, writer secrets and
 * history owed to this member, and the access and writer duties it owes others.
 * Rekey watching runs for every Community, pending joins included ({@link RekeyDuties}); the rest is
 * mounted per Community while there may be work: its saved fold keeps the vsk-13 Roster
 * and has a Private Channel or a Writers ledger, this member holds a Private Channel
 * key, or this member manages Channels; or no fold is saved yet.
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { useAccessDuty } from "@/concord/hooks/useAccessDuty";
import { useChannelAccess, useHistoryAccess } from "@/concord/hooks/useChannelAccess";
import { useJoinedCommunities, useLiveCommunities } from "@/concord/hooks/useCommunityList";
import { useChannelRekeyWatch, useRekeyWatch } from "@/concord/hooks/useRekey";
import { useRosterSettler } from "@/concord/hooks/useRosterSettler";
import { useWriterAccess } from "@/concord/hooks/useWriterAccess";
import { rehydrateCommunity, type CommunityListEntry } from "@/concord/lib/communityList";
import { controlFoldKey, readControlFold } from "@/concord/lib/control";
import { hasPermission, Permissions } from "@/concord/lib/roles";
import type { Community } from "@/concord/lib/types";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useBootGateOpen } from "@/hooks/useBootGateOpen";
import { onFoldedWrite } from "@/lib/foldedCache";

function Duties({ community }: { community: Community }) {
  useChannelAccess(community);
  useHistoryAccess(community);
  useWriterAccess(community);
  useAccessDuty(community);
  // What a Roster write this member makes moves, settled with the write (`settledWrite`).
  useRosterSettler(community);
  return null;
}

/**
 * Every joined Community's key rotations (CORD-06), on the live watch: a Refounding or
 * Private Channel rekey is adopted without the reader opening it, so the wire never sits
 * on retired stream addresses. The one instance per Community; the page only focuses it.
 */
const RekeyDuties = memo(function RekeyDuties({ community }: { community: Community }) {
  useRekeyWatch(community);
  useChannelRekeyWatch(community);
  return null;
});

/**
 * A join the Community List doesn't hold yet (a pending join, kept while the list
 * refuses writes, as when it won't decrypt): only this member's own writer keys,
 * which live in KV and need nothing from the list, so the member can still post.
 */
function PendingJoinWriterAccess({ community }: { community: Community }) {
  useWriterAccess(community);
  return null;
}

const MaybeDuties = memo(function MaybeDuties({ community, me }: { community: Community; me: string }) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["concord", "duties-owed", community.idHex, me], [community.idHex, me]);
  // Judged again as soon as the saved fold changes (an in-memory read).
  useEffect(() => {
    const key = controlFoldKey(community.idHex);
    return onFoldedWrite((k) => {
      if (k === key) void queryClient.invalidateQueries({ queryKey });
    });
  }, [community.idHex, queryClient, queryKey]);
  const { data: owed } = useQuery({
    queryKey,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: async () => {
      const folded = await readControlFold(community.idHex);
      // Nothing saved yet: run, and let the duties' own relay read decide (Vector reads on each follow).
      if (!folded) return true;
      if (!folded.rankedRoster) return false;
      const ledgers = folded.writers instanceof Map ? folded.writers.size : 0;
      const manages = me === folded.ownerHex || (!(folded.banned instanceof Set && folded.banned.has(me)) && hasPermission(folded.roster, me, Permissions.MANAGE_CHANNELS));
      // A member let into a Private Channel collects its key before holding any.
      const privates = folded.channels instanceof Map && [...folded.channels.values()].some((c) => c.isPrivate && !c.deleted);
      return privates || community.privateChannels.length > 0 || ledgers > 0 || manages;
    },
  });
  return owed ? <Duties community={community} /> : null;
});

/** The same entry keeps its Community: a list refetch handed every duty a new object, re-rendering all of them and re-arming each one's effects. */
function useStableCommunities(entries: CommunityListEntry[]): Community[] {
  const byEntry = useRef(new Map<string, Community | null>());
  return useMemo(() => {
    const next = new Map<string, Community | null>();
    const out: Community[] = [];
    for (const e of entries) {
      const sig = JSON.stringify(e);
      const community = byEntry.current.get(sig) ?? rehydrateCommunity(e) ?? null;
      next.set(sig, community);
      if (community) out.push(community);
    }
    byEntry.current = next;
    return out;
  }, [entries]);
}

function CommunityDutiesInner() {
  const entries = useJoinedCommunities();
  const live = useLiveCommunities();
  const me = useCurrentUser().user?.pubkey;
  const communities = useStableCommunities(entries);
  const pendingEntries = useMemo(() => {
    const joined = new Set(entries.map((e) => e.community_id));
    return live.filter((e) => !joined.has(e.community_id));
  }, [entries, live]);
  const pending = useStableCommunities(pendingEntries);
  const rekeyed = useMemo(() => [...communities, ...pending], [communities, pending]);
  if (!me) return null;
  return (
    <>
      {communities.map((c) => (
        <MaybeDuties key={c.idHex} community={c} me={me} />
      ))}
      {pending.map((c) => (
        <PendingJoinWriterAccess key={`pending:${c.idHex}`} community={c} />
      ))}
      {/* A pending join too: a stale invite strands a member right at the join. One
          list, so the watcher stays mounted as the join settles into the list. */}
      {rekeyed.map((c) => (
        <RekeyDuties key={`rekey:${c.idHex}`} community={c} />
      ))}
    </>
  );
}

/** The rows painted just after the boot gate don't wait on the duties' setup; their first pass waits longer anyway. */
const AFTER_GATE_MS = 3_000;

/** Headless; boot-gated so it doesn't compete with first paint. */
export function CommunityDuties() {
  const gateOpen = useBootGateOpen();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!gateOpen) return;
    const timer = setTimeout(() => setReady(true), AFTER_GATE_MS);
    return () => clearTimeout(timer);
  }, [gateOpen]);
  return ready ? <CommunityDutiesInner /> : null;
}
