import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useChatModeration } from "@/concord/hooks/useChannel";
import { useChannelRules } from "@/concord/hooks/useChannelRules";
import { useFloodPolicy } from "@/concord/hooks/useFloodPolicy";
import { openedToChatMsg } from "@/concord/hooks/useTransport";
import { foldTimeline } from "@/concord/lib/chat";
import {
  quarantineMemoryRevision,
  recallQuarantined,
  subscribeQuarantineMemory,
} from "@/concord/lib/quarantineMemory";
import { CHAT_ROW_KINDS, queryRumorsByChannel } from "@/concord/lib/rumorStore";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useMutedPubkeys } from "@/hooks/useMuteList";
import { STORE_READ } from "@/lib/storeQuery";
import { useWireScopes } from "@/wire/useWireScopes";

import type { OpenedChat } from "@/concord/lib/chat";
import type { Channel, Community } from "@/concord/lib/types";
import type { ChatMsg } from "@/components/chat/transport";
import { useAppConfigField } from "@/hooks/useAppConfigField";

/** Rumors read per channel per page. Widened by `loadOlder`, never narrowed. */
const PAGE = 100;
/** Ceiling on the per-channel window (40 channels at the cap is a 20k-row scan). */
const MAX_WINDOW = 1000;

/** Stable empties, so a never-read pane hands out constant identities. */
const NO_MESSAGES: ChatMsg[] = [];
const NO_ROWS: FeedRead = { byChannel: new Map(), perChannel: PAGE };

/** A read, with the window it was read under: a placeholder is judged by its own. */
interface FeedRead {
  byChannel: Map<string, OpenedChat[]>;
  perChannel: number;
}

const ROW_KINDS = new Set(CHAT_ROW_KINDS);

export interface CommunityFeed {
  /** Every channel's messages, NEWEST FIRST. */
  messages: ChatMsg[];
  isLoading: boolean;
  /** Whether an older page exists (see the completeness watermark). */
  hasMore: boolean;
  isLoadingOlder: boolean;
  loadOlder: () => void;
  /**
   * Whether the reader is at the top of the feed. Away from it the feed is held
   * at its newest shown message, so arrivals neither surface above what is being
   * read nor push loaded rows out of the per-channel windows.
   */
  setAtTop: (atTop: boolean) => void;
  /** Lets newer messages in again (as returning to the top does). */
  showNewest: () => void;
}

/**
 * Every message in every channel of a community, merged into one feed (the
 * "All messages" pane). Purely local: reads the decrypted rumor cache, no relay
 * query. `active` gates the read so it doesn't contend with the open channel's
 * timeline read when the pane isn't on screen.
 *
 * Per-channel windows merge into a ragged tail (a busy channel reaches back
 * hours, a quiet one a year), so the feed is cut at the newest point where it is
 * COMPLETE: the latest oldest-row among truncated channels. `loadOlder` widens
 * the window so that watermark recedes; `hasMore` means "a channel was truncated".
 *
 * Each channel is folded on its own before the merge, since the flood detector
 * judges a batch as a cohort, under the Channel's own rules (`useChannelRules`).
 * Quarantined messages are dropped (as in Mentions), not collapsed: this is an
 * aggregate catch-up surface.
 *
 * Away from the top (`setAtTop(false)`, or a `loadOlder`) the read is held at the
 * newest message shown: newer ones would otherwise surface above what is being
 * read and, filling the per-channel windows, cut loaded older rows off the end.
 */
export function useCommunityFeed(
  community: Community | undefined,
  channels: Channel[],
  active: boolean,
): CommunityFeed {
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();
  const { mutedPubkeys } = useMutedPubkeys();
  const moderation = useChatModeration(community, active);
  const rulesFor = useChannelRules(community, channels, active);
  const communityIdHex = community?.idHex;

  // Recomputed only when the channel SET changes, so the query key doesn't churn.
  const channelSig = channels.map((c) => c.idHex).join(",");
  const channelIds = useMemo(() => channels.map((c) => c.idHex), [channelSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const [windowSize, setWindow] = useState(PAGE);
  /** `created_at` (unix seconds) the feed is held at while the reader is away from the top. */
  const [heldAt, setHeldAt] = useState<number | undefined>(undefined);
  useEffect(() => {
    setWindow(PAGE);
    setHeldAt(undefined);
  }, [communityIdHex]);
  // A reopened pane starts at the top.
  useEffect(() => {
    if (!active) setHeldAt(undefined);
  }, [active]);

  const queryKey = useMemo(
    () => ["concord-community-feed", communityIdHex ?? null, channelSig, windowSize, heldAt ?? null] as const,
    [communityIdHex, channelSig, windowSize, heldAt],
  );

  const { data: read = NO_ROWS, isPending, isFetching } = useQuery<FeedRead>({
    ...STORE_READ,
    queryKey,
    queryFn: async ({ signal }) => ({
      byChannel: await queryRumorsByChannel(communityIdHex!, channelIds, {
        perChannel: windowSize,
        ...(heldAt !== undefined ? { until: heldAt } : {}),
        signal,
      }),
      perChannel: windowSize,
    }),
    enabled: active && !!communityIdHex && channelIds.length > 0,
    // A wider or held read keeps the rows on screen until it lands: dropping them
    // empties the pane, which scrolls it back to the newest messages.
    placeholderData: (prev, prevQuery) =>
      prevQuery?.queryKey[1] === (communityIdHex ?? null) && prevQuery?.queryKey[2] === channelSig ? prev : undefined,
    // Backstop for writes from another tab; the wire bus below is the live path.
    refetchInterval: 60_000,
    staleTime: Infinity,
  });

  // Re-fold when the persisted quarantine memory warms or grows.
  const memoryRev = useSyncExternalStore(subscribeQuarantineMemory, quarantineMemoryRevision);
  const floodPolicy = useFloodPolicy();
  const foldSimilar = useAppConfigField("foldSimilarMessages") ?? true;

  // Kept outside the query so a mute/fold/roster change re-derives without re-scanning.
  const { messages, hasMore, newestAt } = useMemo(() => {
    void memoryRev;
    const { byChannel, perChannel } = read;
    // Withheld until the Banlist is folded (see `ChatModerationState.ready`).
    if (byChannel.size === 0 || !moderation.ready) return { messages: NO_MESSAGES, hasMore: false, newestAt: undefined };

    const merged: OpenedChat[] = [];
    // Oldest point back to which EVERY channel has been read (see watermark above).
    let completeSince = 0;

    for (const [idHex, rows] of byChannel) {
      const folded = foldTimeline(rows, moderation, {
        ...(user?.pubkey !== undefined ? { self: user.pubkey } : {}),
        policy: floodPolicy,
        ...rulesFor(idHex),
      });
      // With folding off, only a pause and the Roster still hide rows (as in the channel).
      const dropped = new Set(foldSimilar ? folded.quarantined : [...folded.paused, ...folded.ruled]);
      const remembered = foldSimilar && communityIdHex ? recallQuarantined(communityIdHex, idHex) : undefined;
      if (remembered) for (const id of remembered) dropped.add(id);
      for (const m of folded.messages) if (!dropped.has(m.rumorId)) merged.push(m);

      // Truncation is a property of the RAW read, not the fold: count rows the limit
      // applied to (side events carry their own budget).
      let count = 0;
      let oldest = Number.POSITIVE_INFINITY;
      for (const r of rows) {
        if (!ROW_KINDS.has(r.kind)) continue;
        count++;
        if (r.ms < oldest) oldest = r.ms;
      }
      if (count >= perChannel && oldest < Number.POSITIVE_INFINITY && oldest > completeSince) {
        completeSince = oldest;
      }
    }

    let list = completeSince > 0 ? merged.filter((m) => m.ms >= completeSince) : merged;
    // The placeholder of a held read still holds what arrived since.
    if (heldAt !== undefined) list = list.filter((m) => m.createdAt <= heldAt);
    if (mutedPubkeys.size > 0) list = list.filter((m) => !mutedPubkeys.has(m.author));
    list.sort((a, b) => b.ms - a.ms || (a.rumorId < b.rumorId ? 1 : -1));

    let newestAt: number | undefined;
    for (const m of list) if (newestAt === undefined || m.createdAt > newestAt) newestAt = m.createdAt;

    return {
      messages: list.map(openedToChatMsg),
      hasMore: completeSince > 0 && perChannel < MAX_WINDOW,
      newestAt,
    };
  }, [read, moderation, user?.pubkey, mutedPubkeys, communityIdHex, heldAt, memoryRev, floodPolicy, foldSimilar, rulesFor]);
  const newestAtRef = useRef(newestAt);
  newestAtRef.current = newestAt;

  // Full re-scan rather than a per-channel delta patch: the fold needs each
  // channel's whole window. While the pane is closed the query is disabled, so
  // this only marks it stale and the reopen re-reads; an untouched cache is reused.
  useWireScopes((scopes) => {
    for (const idHex of channelIds) {
      if (scopes.has(`c2:${idHex}`)) {
        void queryClient.invalidateQueries({ queryKey: ["concord-community-feed", communityIdHex ?? null] });
        return;
      }
    }
  });

  const hold = useCallback(() => {
    setHeldAt((at) => at ?? newestAtRef.current);
  }, []);
  const showNewest = useCallback(() => setHeldAt(undefined), []);
  const setAtTop = useCallback((atTop: boolean) => {
    if (atTop) showNewest();
    else hold();
  }, [hold, showNewest]);

  const loadOlder = useCallback(() => {
    // Asked for from the bottom, so the reader is away from the top whatever the scroll said.
    hold();
    setWindow((w) => Math.min(w + PAGE, MAX_WINDOW));
  }, [hold]);

  return useMemo(
    () => ({
      messages,
      // `isPending` alone stays true for a disabled query.
      isLoading: active && !!communityIdHex && channelIds.length > 0 && (isPending || !moderation.ready),
      hasMore,
      isLoadingOlder: isFetching && !isPending,
      loadOlder,
      setAtTop,
      showNewest,
    }),
    [messages, active, communityIdHex, channelIds, isPending, moderation.ready, hasMore, isFetching, loadOlder, setAtTop, showNewest],
  );
}
