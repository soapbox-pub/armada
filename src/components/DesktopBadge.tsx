import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useCommunity, useLiveCommunities } from "@/concord/hooks/useCommunityList";
import { useConcordUnread } from "@/concord/hooks/useConcordUnread";
import { useChannels } from "@/concord/hooks/useControlPlane";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useMutes } from "@/hooks/useMutes";
import { useNip29Servers } from "@/hooks/useNip29Servers";
import { useRelayUnread } from "@/hooks/useRelayUnread";
import { useUserGroupList } from "@/hooks/useUserGroupList";
import { isDesktop, setDesktopBadge } from "@/lib/desktop";
import { groupRefsOn } from "@/lib/nip29";

/** Reports total unread/mention count to the desktop shell for the tray/OS badge. No-op on web. */
export function DesktopBadge() {
  const { user } = useCurrentUser();
  const { data: groupList } = useUserGroupList();
  const communities = useLiveCommunities();

  const servers = useNip29Servers();

  // Keyed by the normalized URL, as the rail and read stamps are, and only for servers the rail shows.
  const byRelay = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const relay of servers) {
      const ids = [...new Set(groupRefsOn(groupList?.groups ?? [], relay).map((g) => g.id))];
      if (ids.length > 0) map.set(relay, ids);
    }
    return map;
  }, [servers, groupList]);

  const [counts, setCounts] = useState<Record<string, number>>({});

  const report = useCallback((key: string, count: number) => {
    setCounts((prev) => (prev[key] === count ? prev : { ...prev, [key]: count }));
  }, []);

  // Only sources still mounted count: a left community or removed server keeps its last report in `counts`.
  const total = useMemo(() => {
    if (!user) return 0;
    let sum = 0;
    for (const relay of byRelay.keys()) sum += counts[relay] ?? 0;
    for (const c of communities) sum += counts[`c2:${c.community_id}`] ?? 0;
    return sum;
  }, [user, byRelay, communities, counts]);
  const lastSent = useRef<number>(-1);
  useEffect(() => {
    if (!isDesktop()) return;
    if (lastSent.current === total) return;
    lastSent.current = total;
    setDesktopBadge(total);
  }, [total]);

  if (!isDesktop() || !user) return null;

  return (
    <>
      {[...byRelay.entries()].map(([relay, groupIds]) => (
        <RelayUnreadCounter
          key={relay}
          relay={relay}
          groupIds={groupIds}
          onCount={report}
        />
      ))}
      {communities.map((c) => (
        <ConcordUnreadCounter
          key={`c2:${c.community_id}`}
          communityId={c.community_id}
          onCount={report}
        />
      ))}
    </>
  );
}

function ConcordUnreadCounter({
  communityId,
  onCount,
}: {
  communityId: string;
  onCount: (key: string, count: number) => void;
}) {
  const community = useCommunity(communityId);
  const channels = useChannels(community, false);
  const { byChannel } = useConcordUnread(community, channels);
  const { isConcordChannelMuted } = useMutes();
  // Mirror the rail: a muted channel doesn't count unless it holds a mention.
  const count = Object.entries(byChannel).filter(
    ([id, u]) => u.mention || !isConcordChannelMuted("c2", communityId, id),
  ).length;
  useEffect(() => {
    onCount(`c2:${communityId}`, count);
  }, [communityId, count, onCount]);
  return null;
}

function RelayUnreadCounter({
  relay,
  groupIds,
  onCount,
}: {
  relay: string;
  groupIds: string[];
  onCount: (key: string, count: number) => void;
}) {
  const { byGroup } = useRelayUnread(relay, groupIds);
  const { isChannelMuted } = useMutes();
  // Muted channels don't count unless they hold a mention.
  const count = Object.entries(byGroup).filter(
    ([id, g]) => g.mention || !isChannelMuted(relay, id),
  ).length;
  useEffect(() => {
    onCount(relay, count);
  }, [relay, count, onCount]);
  return null;
}
