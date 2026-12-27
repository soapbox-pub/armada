import { useNostr } from "@nostrify/react";
import { clockNowMs, nowSecs } from "@/lib/relayClock";
import { sendsIn, sendTarget, writerGroup, writerKeyAt } from "@/concord/lib/writerKeys";
import { hashKey, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { citationFor, dissolvedAt, useControlFold, useDissolved } from "@/concord/hooks/useControlPlane";
import { cachedCommunity } from "@/concord/hooks/useCommunityList";
import { channelsView } from "@/concord/lib/community";
import { useGuestbook } from "@/concord/hooks/useGuestbook";
import { joinOwedOnPost, timeoutRunning, type GuestbookHistory } from "@/concord/lib/guestbook";
import { attemptGuestbookJoin, getPendingGuestbookJoin, queueGuestbookJoin, type JoinPublisher } from "@/concord/lib/pendingGuestbookJoin";
import type { StreamSigner } from "@/concord/lib/stream";
import { BoundedMap } from "@/lib/boundedMap";
import { heldRoleMentions, pingableRoles, rolePings } from "@/concord/lib/roleMentions";
import { canScrub, scrubbedDeleteExpiry, scrubOwnWraps, sendWrapOwner } from "@/concord/lib/wrapScrub";
import { useAccountSecret } from "@/hooks/useAccountSecret";
import { channelRules, mayHideIn, postHolder, reactsIn } from "@/concord/lib/channelJudges";
import { mayCommentIn } from "@/concord/lib/forumState";
import { persistTimelineSnapshot, prewarmTimelineSnapshot, takeSnapshotSeed } from "@/concord/hooks/timelineSnapshot";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useKeyedMemo } from "@/hooks/useKeyedMemo";
import type { SendStatus, SendStatusMap } from "@/hooks/useSendStatusMap";
import {
  buildConcordCommentTags,
  filterEpochCutoff,
  foldTimeline,
  forgetChatSkips,
  isHeldAhead,
  openChatBatch,
  type ChatModeration,
  type FoldedTimeline,
  type OpenedChat,
} from "@/concord/lib/chat";
import { backfillStore, historyRelays, LOAD_OLDER_MAX_PAGES, setChannelSyncContext } from "@/concord/lib/channelSync";
import { KIND_COMMENT, KIND_DELETE, KIND_EDIT, KIND_MESSAGE, KIND_POLL, KIND_POLL_VOTE, KIND_POST_STATE, KIND_REACTION, KIND_SEAL_ENCRYPTED } from "@/concord/lib/kinds";
import { clientTag } from "@/lib/clientTag";
import {
  clearStreamExhausted,
  CHAT_ROW_KINDS,
  queryChannelFirstSeenCached,
  queryChannelPageBefore,
  queryChannelRumors,
  queryChannelRumorsByIds,
  queryChannelWindow,
  readStreamCursor,
  scheduleExpiredSweep,
  updateStreamCursor,
  writeRumors,
  onFreshChat,
  pendingChatRows,
  peekPendingWraps,
  ackPendingWraps,
  removeRumors,
  type StreamCursor,
} from "@/concord/lib/rumorStore";
import { readForward, type WindowRead } from "@/concord/lib/readForward";
import {
  discardOutgoing,
  failOutgoing,
  getOutgoing,
  outgoingStatusMap,
  putOutgoing,
  recordToRow,
  updateOutgoing,
  subscribeOutgoing,
  unsealedOutgoingRows,
  withoutMsTag,
  type OutgoingRecord,
} from "@/concord/lib/outgoing";
import { isRelayTrusted, verifyOutgoing, type VerifyPool } from "@/concord/lib/outgoingVerify";
import {
  quarantineMemoryRevision,
  recallQuarantined,
  rememberQuarantined,
  subscribeQuarantineMemory,
} from "@/concord/lib/quarantineMemory";
import { recordSightings, sightingsRevision, subscribeSightings } from "@/concord/lib/mediaTrust";
import { useFloodPolicy } from "@/concord/hooks/useFloodPolicy";
import { citationToTag, type AuthorityCitation } from "@/concord/lib/edition";
import { citationSatisfied } from "@/concord/lib/control";
import { whenAuthSettled } from "@/concord/lib/planeSync";
import { useActivePause } from "@/concord/hooks/usePause";
import { isAuthorized, isStaff, Permissions } from "@/concord/lib/roles";
import { chatExpiresAt, expirationOf, messageExpirationOf } from "@/concord/lib/disappearing";
import { consumeSend, isRateLimitedKind, SendRateLimitError } from "@/concord/lib/sendRateLimit";
import { buildRumor, channelBindingTags, FUTURE_HOLD_MS, sealRumor, wrapSeal } from "@/concord/lib/stream";
import type { NostrRumor } from "@/lib/nostrRumor";
import type { Channel, Community } from "@/concord/lib/types";
import { publishTimeoutMs } from "@/lib/publishTimeout";
import { logSync, sinceMs } from "@/lib/syncLog";
import { STORE_READ } from "@/lib/storeQuery";
import { markOwnWebPushEvent } from "@/lib/webPushState";
import { invalidateSyncTopic, restartSyncTopic } from "@/sync/syncManager";
import { useSyncTopic } from "@/sync/useSyncTopic";
import { useWireScopes } from "@/wire/useWireScopes";
import { shareByRumorId } from "@/lib/shareRows";
import { evictRemovedMessageMedia } from "@/lib/evictMessageMedia";
import { otherUsersOfMedia } from "@/lib/removeMessageFromDevice";
import { getArmadaDB } from "@/lib/db/armadaDB";

import type { NostrEvent } from "@nostrify/nostrify";
import { getLocale, t } from "@/i18n";
import { useHotAuthors } from "@/lib/hotAuthors";
import { accessPlane } from "@/concord/lib/delivery";
import { KEY_READ_HOT_LIMIT } from "@/concord/hooks/useChannelAccess";
import { hex32 } from "@/concord/lib/derive";

export const channelKey = (channelIdHex: string | null) => ["concord", "channel", channelIdHex] as const;

/** `rows` no older than the oldest of `window`; all of them when there is no window yet. */
export function aboveWindowFloor<T extends { ms: number }>(rows: T[], window: readonly { ms: number }[] | undefined): T[] {
  if (!window || window.length === 0) return rows;
  let floor = Infinity;
  for (const r of window) if (r.ms < floor) floor = r.ms;
  return rows.every((r) => r.ms >= floor) ? rows : rows.filter((r) => r.ms >= floor);
}
const deletedKey = (channelIdHex: string | null) => ["concord", "msg-deleted", channelIdHex] as const;

/** Reactions share the wrap kind with messages (no relay pre-filter), so the window absorbs both. */
const WINDOW_SIZE = 100;

/**
 * Flood detector history window: time-based to capture the QUIET before a
 * flood (a row count spends itself on the flood); 7 days covers weekend lulls.
 */
const FLOOD_HISTORY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const FLOOD_HISTORY_MAX_ROWS = 4000;

/** When each author was first heard in the channel, over the flood detector's history window. */
export function readChannelFirstSeen(communityIdHex: string, channelIdHex: string, signal?: AbortSignal) {
  return queryChannelFirstSeenCached(communityIdHex, channelIdHex, {
    sinceMs: Date.now() - FLOOD_HISTORY_WINDOW_MS,
    limit: FLOOD_HISTORY_MAX_ROWS,
    ...(signal ? { signal } : {}),
  });
}

/** The channel's first-seen read, shared by the timeline and the badge fold (one cache entry). */
export function channelFirstSeenQuery(communityIdHex: string | undefined, channelIdHex: string | null | undefined) {
  return {
    ...STORE_READ,
    queryKey: ["concord-channel-first-seen", communityIdHex ?? null, channelIdHex ?? null] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => readChannelFirstSeen(communityIdHex!, channelIdHex!, signal),
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
  };
}

/** Oldest held root rotation or first-seen arrival (ms): the drown rule's precedent floor. */
export function establishedSince(
  heldRoots: Community["heldRoots"] | undefined,
  firstSeen: ReadonlyMap<string, number> | undefined,
): number | undefined {
  let oldest: number | undefined;
  for (const r of heldRoots ?? []) {
    if (typeof r.retiredAt === "number") {
      const ms = r.retiredAt * 1000;
      if (oldest === undefined || ms < oldest) oldest = ms;
    }
  }
  if (firstSeen) for (const ms of firstSeen.values()) if (oldest === undefined || ms < oldest) oldest = ms;
  return oldest;
}

const EMPTY_RAW: OpenedChat[] = [];
const NO_RULES: ReturnType<typeof channelRules> = {};

export interface ChannelTimelineFocus {
  messageId?: string;
  threadRoot?: string;
}

export function upsertOpenedChat(old: OpenedChat[] | undefined, incoming: OpenedChat[]): OpenedChat[] {
  const byId = new Map<string, OpenedChat>();
  for (const m of old ?? []) byId.set(m.rumorId, m);
  let changed = false;
  for (const m of incoming) {
    if (!byId.has(m.rumorId)) {
      byId.set(m.rumorId, m);
      changed = true;
    }
  }
  if (!changed && old) return old;
  return [...byId.values()].sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.rumorId < b.rumorId ? -1 : 1));
}

const upsert = upsertOpenedChat;

/** Swap in `row` for the cached row with its rumor id (`upsert` keeps the old one). */
function replaceRow(old: OpenedChat[] | undefined, row: OpenedChat): OpenedChat[] {
  const i = old?.findIndex((m) => m.rumorId === row.rumorId) ?? -1;
  if (!old || i < 0) return upsert(old, [row]);
  const next = old.slice();
  next[i] = row;
  return next;
}

/**
 * Scroll-back resume point, kept per channel beside the cache. Not derived
 * from the cache's oldest row: a retained permalink row can be far older and skip the gap.
 */
interface PageCursor {
  until: number;
  ids: Set<string>;
}
const ROW_KINDS = new Set(CHAT_ROW_KINDS);
const pageCursors = new Map<string, PageCursor>();

function lowerCursor(cursor: PageCursor | undefined, events: readonly OpenedChat[]): PageCursor | undefined {
  let out = cursor;
  for (const ev of events) {
    if (!ROW_KINDS.has(ev.kind)) continue;
    if (!out || ev.createdAt < out.until) out = { until: ev.createdAt, ids: new Set([ev.rumorId]) };
    else if (ev.createdAt === out.until) out.ids.add(ev.rumorId);
  }
  return out;
}

function cursorHolds(cursor: PageCursor | undefined, data: readonly OpenedChat[]): cursor is PageCursor {
  return !!cursor && data.some((m) => cursor.ids.has(m.rumorId));
}

/** A cursor that {@link lowerCursor} may extend without touching `cursor`. */
function copyCursor(cursor: PageCursor | undefined): PageCursor | undefined {
  return cursor && { until: cursor.until, ids: new Set(cursor.ids) };
}

/**
 * History loaded around a jumped-to message older than the present's run. It
 * is shown ALONE (`span`) until reading forward closes the gap to the present,
 * so the reader never sees two runs with a silent hole between them, and the
 * gap is never filled newest-first above the message they came to read.
 */
interface DetachedRun {
  id: number;
  channelIdHex: string;
  /** Older paging resumes below this. */
  bottom: PageCursor;
  /** Loaded whole up to this second. */
  top: number;
  exhausted: boolean;
}
let detachedRunIds = 0;

/** Rows the forward read aims for per call. */
const NEWER_WANT = 50;
/** First forward window; grown or halved by {@link readForward}. */
const NEWER_FIRST_SPAN_SECS = 3600;
const NEWER_MAX_READS = 12;
/** Relay pages per forward window: a window that needs more is halved instead. */
const NEWER_RELAY_PAGES = 2;
/** Forward calls in one `loadNewer` while each comes back empty (a quiet stretch). */
const NEWER_PASSES = 3;

/** Rows read below a jumped-to message when its run opens. */
const RUN_CONTEXT = 50;

/** The `created_at` range a timeline shows; `to` is set while a detached run is shown. */
export interface TimelineSpan {
  from: number;
  to?: number;
}

/** The free pages a read gets past messages dated ahead (Vector's `MAX_EARLY_PAGES`). */
const MAX_HELD_PAGES = 20;

/** A message the fold holds back for being dated ahead (CORD-03 §3). */
const heldAhead = (m: OpenedChat, nowMs: number) => isHeldAhead(m.kind, m.ms, nowMs);

const countRows = (rows: readonly OpenedChat[]) => {
  const nowMs = clockNowMs();
  return rows.filter((m) => ROW_KINDS.has(m.kind) && !heldAhead(m, nowMs)).length;
};

export interface ChatModerationState extends ChatModeration {
  /**
   * Whether a control fold (live or restored) backs this context. Until then
   * `banned` is empty for want of a Banlist, not because nobody is banned, so
   * a read surface withholds rows rather than painting banned authors.
   */
  ready: boolean;
}

/**
 * Moderation context from the control fold. AMBIENT callers (rail, badges)
 * must pass `active` false: one active observer lights the shared key into
 * a per-community network fan-out (see `useConcordUnread.network.test.tsx`).
 */
export function useChatModeration(
  community: Community | undefined,
  active = true,
): ChatModerationState {
  const { data: folded } = useControlFold(community, active);
  const { data: dissolvedAtMs } = useDissolved(community, active);
  const reader = useCurrentUser().user?.pubkey;
  const heldRoles = useMemo(() => (folded && reader ? heldRoleMentions(folded.roster, reader) : []), [folded, reader]);
  return useMemo(() => {
    return {
      ready: folded !== undefined,
      banned: folded?.banned ?? new Set<string>(),
      canDelete: (deleter: string, author: string, action?: { citation?: AuthorityCitation; ms: number }, channelIdHex?: string) => {
        if (!folded || !community) return false;
        // CORD-02 §9: death is an ORDERING rule — only actions after the tombstone
        // are refused, or old moderation would be un-hidden. Self-deletes short-circuit earlier.
        if (dissolvedAtMs !== null && dissolvedAtMs !== undefined && action && action.ms > dissolvedAtMs) {
          return false;
        }
        // Against the CURRENT roster: a citation is a completeness floor, never a grant (CORD-04 §5).
        if (!mayHideIn(folded, deleter, author, channelIdHex)) {
          return false;
        }
        // Sync floor: uncited means we haven't read enough of their Grant, so park.
        return citationSatisfied(folded, community.id, deleter, action?.citation);
      },
      // CORD-08 §4: only from MANAGE_METADATA; unverifiable until the fold lands.
      canSetTimer: (author: string) =>
        Boolean(folded && isAuthorized(folded.roster, author, folded.ownerHex, Permissions.MANAGE_METADATA)),
      isStaff: (author: string) => Boolean(folded && isStaff(folded.roster, author, folded.ownerHex)),
      canMentionEveryone: (author: string) => Boolean(folded && isAuthorized(folded.roster, author, folded.ownerHex, Permissions.MENTION_EVERYONE)),
      mentionRolesFor: (author: string) => (folded ? pingableRoles(folded.roster, author, folded.ownerHex) : []),
      pingsByRole: (author: string, content: string, tags: string[][]) =>
        Boolean(folded && heldRoles.length > 0 && rolePings(content, tags, heldRoles, isAuthorized(folded.roster, author, folded.ownerHex, Permissions.MENTION_EVERYONE))),
      holdsPost: postHolder(folded, community?.id),
    };
  }, [folded, community, dissolvedAtMs, heldRoles]);
}

/**
 * One channel's timeline, local-first from the decrypted rumor store and
 * folded with moderation in memory. Wraps are never persisted.
 *
 * LOCAL-FIRST IS THE LOADING CONTRACT: the queryFn resolves on the store read;
 * park drain and relay catch-up repaint via `setQueryData` and report as sync
 * activity, never `isLoading`.
 */
export function useChannelTimeline(
  community: Community | undefined,
  channel: Channel | undefined,
  /** Known from the URL on first render, so the snapshot can seed before a {@link Channel} exists. */
  routeChannelIdHex?: string | null,
  focus?: ChannelTimelineFocus,
) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const moderation = useChatModeration(community);
  // The snapshot is keyed by reader: it's read before any key proves membership.
  const { user: readingUser } = useCurrentUser();
  // CORD-04 §8 pause; `useActivePause` schedules the `until` wake. Scalar so
  // the memo isn't defeated by a fresh object.
  const pauseSince = useActivePause(community)?.since;

  const channelIdHex = channel?.idHex ?? routeChannelIdHex ?? null;

  // CORD-04 §8: collapse posts inside their author's running Timeout, and, in an open
  // Channel on the vsk-13 Roster, posts whose author can't send there.
  const { data: control } = useControlFold(community);
  const { timeouts, history } = useGuestbook(control ? community : undefined);
  const publicUntil = channel?.publicUntil;
  // A restricted Channel's posts stand by its Writers ledger (CORD-03 §1).
  const rules = useMemo(
    () => (channelIdHex ? channelRules(control, channelIdHex, community?.id, timeouts, history, clockNowMs(), publicUntil) : NO_RULES),
    [control, channelIdHex, community?.id, timeouts, history, publicUntil],
  );
  // Cutoffs and addresses included: retirement can change without the epoch set changing,
  // and a published plane (CORD-03 §2) can share an epoch number with a held one.
  const epochSig = channel?.streams.map((s) => `${s.epoch}:${s.group.pk.slice(0, 16)}:${s.retiredAt ?? ""}`).join(",") ?? "";
  const queryKey = useMemo(() => channelKey(channelIdHex), [channelIdHex]);
  const focusIds = useMemo(
    () => [...new Set([focus?.threadRoot, focus?.messageId].filter((id): id is string => Boolean(id)))],
    [focus?.threadRoot, focus?.messageId],
  );
  const focusSig = focusIds.join(",");

  // Seed from the persisted window before the fold chain resolves (see timelineSnapshot).
  const viewerPubkey = readingUser?.pubkey;
  useEffect(() => {
    if (!viewerPubkey || !channelIdHex) return;
    void prewarmTimelineSnapshot(queryClient, viewerPubkey, channelIdHex, channelKey(channelIdHex));
  }, [viewerPubkey, channelIdHex, queryClient]);

  // Physically purge expired messages (CORD-08 §3); self-gated per community.
  useEffect(() => (community?.idHex ? scheduleExpiredSweep(community.idHex) : undefined), [community?.idHex]);

  // Keeps a live re-read from turning `hasMore` back on.
  const endReachedRef = useRef(false);
  // Rows handed over ahead of their commit (`onFreshChat`), until a store read holds them.
  const freshRowsRef = useRef(new Map<string, OpenedChat>());
  const [hasMore, setHasMore] = useState(true);
  // Older pages in flight, the present's and a run's alike: the flag clears with the last.
  const olderLoadsRef = useRef(new Set<symbol>());
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const beginOlderLoad = useCallback(() => {
    const token = Symbol();
    olderLoadsRef.current.add(token);
    setIsLoadingOlder(true);
    return () => {
      if (olderLoadsRef.current.delete(token)) setIsLoadingOlder(olderLoadsRef.current.size > 0);
    };
  }, []);
  // Wakes the fold (reads Date.now()) when a held future-dated message's time arrives.
  const [revealTick, setRevealTick] = useState(0);
  // The relay backfills in flight; aborted when the channel changes or unmounts.
  const olderAbortsRef = useRef(new Set<AbortController>());
  const newerAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    for (const controller of olderAbortsRef.current) controller.abort();
    olderAbortsRef.current.clear();
    newerAbortRef.current?.abort();
  }, [channelIdHex]);
  // Which run each in-flight page belongs to (0 = the present's), so a jump can
  // start paging its own run while a stale page drains.
  const olderBusyRef = useRef(new Set<number>());
  const newerBusyRef = useRef<number | null>(null);
  const [isLoadingNewer, setIsLoadingNewer] = useState(false);

  // Mirrored in a ref so pages in flight test the run they started against.
  const [run, setRunState] = useState<DetachedRun | null>(null);
  const runRef = useRef<DetachedRun | null>(null);
  const setRun = useCallback((next: DetachedRun | null) => {
    runRef.current = next;
    setRunState(next);
  }, []);
  const liveRun = run && run.channelIdHex === channelIdHex ? run : null;

  // The present's floor lives in `pageCursors`; a move no cache write announces still re-renders.
  const [cursorRev, setCursorRev] = useState(0);
  const noteCursor = useCallback((key: string, next: PageCursor | undefined) => {
    const prev = pageCursors.get(key);
    if (next) pageCursors.set(key, next);
    else pageCursors.delete(key);
    if (prev?.until !== next?.until) setCursorRev((n) => n + 1);
  }, []);

  useEffect(() => {
    endReachedRef.current = false;
    setHasMore(true);
    olderLoadsRef.current.clear();
    setIsLoadingOlder(false);
    setIsLoadingNewer(false);
    setRun(null);
  }, [channelIdHex, setRun]);

  // A new stream key may unlock history: reset failures/exhaustion and force a round. One
  // landing while the channel is open restarts the round now, rather than letting the old
  // round finish keyless and the next wait out the min interval.
  const streamsSeen = useRef<{ id: string; sig: string } | undefined>(undefined);
  useEffect(() => {
    if (!channelIdHex) return;
    forgetChatSkips();
    endReachedRef.current = false;
    void clearStreamExhausted(channelIdHex);
    const prev = streamsSeen.current;
    streamsSeen.current = { id: channelIdHex, sig: epochSig };
    if (prev?.id === channelIdHex && prev.sig !== epochSig) restartSyncTopic(`c2:${channelIdHex}`);
    else invalidateSyncTopic(`c2:${channelIdHex}`);
    queryClient.invalidateQueries({ queryKey: channelKey(channelIdHex) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epochSig]);

  // The open Channel's reads go ahead of everything queued on each relay (reqScheduler.ts).
  const hotPks = useMemo(() => channel?.streams.map((s) => s.group.pk), [channel]);
  useHotAuthors(hotPks, useMemo(() => hotPks?.join(",") ?? "", [hotPks]));
  // So does a key owed to this member on its access plane ("Your key to post here is on
  // its way"), read a small page at a time; the plane's whole read is a duty's, and isn't.
  // Its pages alone also hold bulk reads back while out (`HotHold`).
  const keyPks = useMemo(() => {
    if (!community || !channelIdHex) return undefined;
    try {
      return [accessPlane(community, hex32(channelIdHex)).pk];
    } catch {
      return undefined; // no root to derive it from: nothing to hold
    }
  }, [community, channelIdHex]);
  useHotAuthors(keyPks, keyPks?.[0] ?? "", KEY_READ_HOT_LIMIT, true);

  // The sync scheduler owns catch-up; register the `c2:` context BEFORE the
  // want so a round never starts without it. Freshness is a durable stamp.
  useEffect(() => {
    if (!community || !channel) return;
    return setChannelSyncContext(channel.idHex, { nostr, community, channel });
  }, [nostr, community, channel]);
  useSyncTopic(community && channel ? `c2:${channel.idHex}` : undefined);

  // WireSync decrypts live wraps and rings `c2:<idHex>`; we just re-read.
  // `c2park:<streamPk>` covers wraps the wire parked (spec not yet past a
  // rekey), drained by the queryFn's peekPendingWraps pass.
  useWireScopes((scopes) => {
    if (!channelIdHex) return;
    const mine =
      scopes.has(`c2:${channelIdHex}`) ||
      scopes.has(`c2old:${channelIdHex}`) ||
      scopes.has(`c2cur:${channelIdHex}`) ||
      (channel?.streams.some((s) => scopes.has(`c2park:${s.group.pk}`)) ?? false);
    if (mine) {
      void queryClient.invalidateQueries({ queryKey: channelKey(channelIdHex) });
    }
  });

  // Exact route-target lookup in its own key, so `/m/<id>` changes always look up.
  const focusQuery = useQuery<OpenedChat[]>({
    ...STORE_READ,
    queryKey: ["concord", "channel-focus", community?.idHex ?? null, channelIdHex, focusSig],
    queryFn: ({ signal }) =>
      queryChannelRumorsByIds(community!.idHex, channelIdHex!, focusIds, { signal }),
    enabled: Boolean(community && channel && channelIdHex && focusIds.length > 0),
    staleTime: Infinity,
  });

  const query = useQuery<OpenedChat[]>({
    queryKey,
    // Keyed: older pages shift every index (see shareRows).
    structuralSharing: shareByRumorId,
    // Store-read policy: no offline pause or backoff behind the skeleton.
    ...STORE_READ,
    enabled: Boolean(community && channel),
    staleTime: 10_000,
    // Keep previous data only for THIS channel, decided from the previous query's
    // key (a ref would be stale since this closure re-runs every pending render).
    placeholderData: (prev, prevQuery) =>
      prevQuery && hashKey(prevQuery.queryKey) === hashKey(queryKey) ? prev : undefined,
    // No refetch timer: live via the wire, catch-up via the scheduler.
    queryFn: async ({ signal }) => {
      const cursorKeyId = channelIdHex ?? "";

      // Drain natively parked wraps AFTER the store paint (it opens another IDB and
      // decrypts). Decode without the abort signal; ack only what decoded.
      const drainParked = async () => {
        const parked = await peekPendingWraps(channel!.streams.map((s) => s.group.pk));
        if (parked.length === 0) return;
        const opened = await openChatBatch(parked, channel!);
        // The ack DELETES the parked wrap, so only after the write succeeds.
        if (!(await writeRumors(community!.idHex, opened))) return;
        const openedWrapIds = new Set(opened.map((o) => o.wrapId));
        ackPendingWraps(parked.filter((w) => openedWrapIds.has(w.id)).map((w) => w.id));
      };

      const composeFromStore = async (): Promise<OpenedChat[]> => {
        // Only the NEWEST page: older pages are already cached, and re-reading them
        // made every live message cost the whole window.
        const [rumors, saved] = await Promise.all([
          queryChannelRumors(community!.idHex, channelIdHex!, {
            limit: WINDOW_SIZE,
            signal,
          }),
          readStreamCursor(cursorKeyId),
        ]);
        // Rows already shown whose write landed after this read began, or hasn't yet:
        // collected now, since a busy boot's read can take seconds.
        const stored = new Set(rumors.map((r) => r.rumorId));
        const fresh = freshRowsRef.current;
        for (const id of stored) fresh.delete(id);
        // Rows below a full page are history, read when the reader pages back to them.
        const extra = aboveWindowFloor(
          [...fresh.values(), ...pendingChatRows(channelIdHex!)].filter((r) => !stored.has(r.rumorId)),
          rumors.length >= WINDOW_SIZE ? rumors : undefined,
        );
        setHasMore(!endReachedRef.current && (rumors.length >= WINDOW_SIZE || !saved?.exhausted));
        // A snapshot seed is replaced, not merged into: a row only it holds was never stored.
        const prev = takeSnapshotSeed(viewerPubkey, channelIdHex!)
          ? []
          : (queryClient.getQueryData<OpenedChat[]>(queryKey) ?? []).filter((m) => m.channelIdHex === channelIdHex);
        // A cursor for a dropped cache would skip rows; restart it from this page.
        const held = pageCursors.get(cursorKeyId);
        noteCursor(cursorKeyId, lowerCursor(cursorHolds(held, prev) ? held : undefined, rumors));
        // Fold in freshly-decrypted events directly (don't race the write). The
        // cutoff filter re-applies to rows stored before a rotation was known.
        return filterEpochCutoff(upsert(prev, extra.length > 0 ? upsert(rumors, extra) : rumors), channel!);
      };

      const existing = queryClient.getQueryData<OpenedChat[]>(queryKey);

      if (existing && existing.length > 0) {
        void (async () => {
          if (signal.aborted) return;
          queryClient.setQueryData<OpenedChat[]>(queryKey, await composeFromStore());
          await drainParked();
        })().catch(() => undefined);
        return existing;
      }

      // An empty store is a SYNC state, not a loading one: history comes from the scheduler's backfill.
      const local = await composeFromStore();
      void drainParked().catch(() => undefined);
      return local;
    },
  });

  // Sends that never sealed live only in the outgoing record, so a reload still shows them (failed).
  // Identity-stable: an outgoing change that adds no such row re-renders nothing.
  const unsealed = useSyncExternalStore(subscribeOutgoing, () => unsealedOutgoingRows(viewerPubkey, channelIdHex));

  // Focused rows paint immediately and are retained in the channel cache after `/m/` clears.
  // Keyed per channel so a switch-back returns the same array (downstream memos bail).
  const raw = useKeyedMemo(
    channelIdHex,
    () => {
      const base = unsealed.length > 0 ? upsert(query.data, unsealed) : (query.data ?? EMPTY_RAW);
      return channel ? filterEpochCutoff(upsert(base, focusQuery.data ?? EMPTY_RAW), channel) : base;
    },
    [query.data, focusQuery.data, channel, unsealed],
  );
  useEffect(() => {
    const rows = focusQuery.data;
    if (!channel || !rows || rows.length === 0) return;
    // Only ADD to a window the channel read produced: seeding an empty cache
    // would resolve the query to these rows alone and break the permalink jump.
    const old = queryClient.getQueryData<OpenedChat[]>(queryKey);
    if (!old || old.length === 0) return;
    // Terminates: a refused row never grows the window.
    const next = filterEpochCutoff(upsert(old, rows), channel);
    if (next.length === old.length) return;
    queryClient.setQueryData<OpenedChat[]>(queryKey, next);
  }, [channel, focusQuery.data, query.data, queryClient, queryKey]);

  // Content-compared inside, so churn doesn't rewrite it.
  useEffect(() => {
    if (viewerPubkey && channelIdHex && raw.length > 0) {
      void persistTimelineSnapshot(viewerPubkey, channelIdHex, raw);
    }
  }, [viewerPubkey, channelIdHex, raw]);

  // Every write into the channel's cache; rows a filter refuses never grow it.
  const mergeRows = useCallback((rows: OpenedChat[]) => {
    if (rows.length === 0 || !channel) return;
    const prev = (queryClient.getQueryData<OpenedChat[]>(queryKey) ?? []).filter(
      (m) => m.channelIdHex === channelIdHex,
    );
    queryClient.setQueryData<OpenedChat[]>(queryKey, filterEpochCutoff(upsert(prev, rows), channel));
  }, [channel, channelIdHex, queryClient, queryKey]);

  // What a write is about to store shows now; its commit's ring re-reads the store
  // after. Only into a timeline already showing rows: the first read stays the store's.
  const mergeRowsRef = useRef(mergeRows);
  mergeRowsRef.current = mergeRows;
  useEffect(() => {
    if (!channelIdHex) return;
    const fresh = freshRowsRef.current;
    const off = onFreshChat(channelIdHex, (rows) => {
      // Only what falls in the window: history the background walk writes below it stays
      // in the store until the reader pages back, or the window grows to the whole channel.
      const inWindow = aboveWindowFloor(rows, queryClient.getQueryData<OpenedChat[]>(channelKey(channelIdHex)));
      for (const r of inWindow) fresh.set(r.rumorId, r);
      if ((queryClient.getQueryData<OpenedChat[]>(channelKey(channelIdHex))?.length ?? 0) > 0) mergeRowsRef.current(inWindow);
    });
    return () => {
      off();
      fresh.clear();
    };
  }, [channelIdHex, queryClient]);

  // One page below the cursor: the rows it shows, and whether any it read were held back.
  const loadOlderPage = useCallback(async (): Promise<{ shown: number; held: boolean }> => {
    const cursorKeyId = channelIdHex ?? "";
    const nowMs = clockNowMs();
    const shownOf = (rows: readonly OpenedChat[]) => rows.filter((m) => (m.kind === KIND_MESSAGE || m.kind === KIND_POLL) && !heldAhead(m, nowMs)).length;
    const before = shownOf((queryClient.getQueryData<OpenedChat[]>(queryKey) ?? []).filter((m) => m.channelIdHex === channelIdHex));
    const endLoad = beginOlderLoad();
    let controller: AbortController | undefined;
    try {
      // One bounded store read below the cursor; relays only when the store runs short.
      // How far the store is whole, read BEFORE its page: a round landing between the two
      // would otherwise say everything is read over a page taken without its rows.
      const saved = await readStreamCursor(cursorKeyId);
      const cached = queryClient.getQueryData<OpenedChat[]>(queryKey) ?? [];
      const held = pageCursors.get(cursorKeyId);
      const cursor = cursorHolds(held, cached) ? held : undefined;
      let added: OpenedChat[] = [];
      let localFull = false;
      if (cursor) {
        const page = await queryChannelPageBefore(community!.idHex, channelIdHex!, {
          until: cursor.until,
          skip: cursor.ids,
          limit: WINDOW_SIZE,
        });
        added = page.events;
        localFull = page.full;
      }

      // The timeline shows nothing below the floor, so it moves with each page.
      const mergeIntoView = (rows: OpenedChat[]) => {
        if (rows.length === 0) return;
        mergeRows(rows);
        noteCursor(cursorKeyId, lowerCursor(copyCursor(pageCursors.get(cursorKeyId)), rows));
      };

      let exhausted = false;
      if (!localFull) {
        exhausted = !!saved?.exhausted;
        // `oldest` is 0 until a round's older pass records one. Inside the synced region
        // relays are read on from it; otherwise from the timeline's floor, or the top.
        const frontier = saved?.oldest || undefined;
        const inSynced = frontier !== undefined && (!cursor || cursor.until >= frontier);
        const until = inSynced ? frontier : cursor?.until;
        if (!exhausted) {
          // Paint what the store had before waiting on relays.
          mergeIntoView(added);
          const relayRead = new AbortController();
          controller = relayRead;
          olderAbortsRef.current.add(relayRead);
          let writeFailed = false;
          const pendingWrites: Promise<boolean>[] = [];
          const older = await backfillStore(nostr, historyRelays(community!), channel!, relayRead.signal, {
            until,
            maxPages: LOAD_OLDER_MAX_PAGES,
            emptyOk: true,
            // A kind-1059 REQ racing NIP-42 is CLOSED and reads as empty.
            beforeRelay: (url, pageSignal) => whenAuthSettled(url, () => channel!.streams.map((s) => s.group), pageSignal),
            // Each page joins the timeline as it lands, so a reader at the top isn't
            // held until every page of the run has been read.
            onPage: async (events) => {
              if (relayRead.signal.aborted) return;
              const opened = await openChatBatch(events, channel!);
              if (opened.length === 0 || relayRead.signal.aborted) return;
              // Painted before the write lands; only the cursor waits on it.
              const stored = writeRumors(community!.idHex, opened);
              void stored.then((ok) => {
                if (!ok) writeFailed = true;
              });
              pendingWrites.push(stored);
              added = upsert(added, opened);
              mergeIntoView(opened);
            },
          });
          // The view that asked is gone; its query key is no longer read.
          if (relayRead.signal.aborted) return { shown: 0, held: false };
          // A clean answer with nothing below `until` (inclusive, so the floor's own rows
          // come back) ends paging for this view only; it isn't persisted, since such a
          // run can't seal the cursor.
          exhausted = older.exhausted || (!older.failed && older.oldest === undefined && until !== undefined);

          // Never touches `newest` (the scheduler's job). The merge is monotonic and
          // serialized per scope in `updateStreamCursor`, so concurrent writers merge.
          // A page that failed to commit must never be covered by the cursor. A read from
          // the floor would claim the unread stretch above it as covered.
          void Promise.all(pendingWrites).then(() => {
            if (writeFailed || (until !== undefined && !inSynced)) return;
            return updateStreamCursor(cursorKeyId, {
              oldest: older.coveredDownTo,
              exhausted: older.exhausted ? true : undefined,
            });
          });
        }
      }

      const next = lowerCursor(copyCursor(cursor), added);
      if (next) noteCursor(cursorKeyId, next);
      endReachedRef.current = !localFull && exhausted;
      setHasMore(!endReachedRef.current);

      const prev = (queryClient.getQueryData<OpenedChat[]>(queryKey) ?? []).filter(
        (m) => m.channelIdHex === channelIdHex,
      );
      const merged = filterEpochCutoff(upsert(prev, added), channel!);
      queryClient.setQueryData<OpenedChat[]>(queryKey, merged);
      return { shown: Math.max(0, shownOf(merged) - before), held: added.some((m) => heldAhead(m, nowMs)) };
    } finally {
      if (controller) olderAbortsRef.current.delete(controller);
      endLoad();
    }
  }, [nostr, community, channel, channelIdHex, queryClient, queryKey, mergeRows, noteCursor, beginOlderLoad]);

  // A page that only stepped past messages dated ahead pages on, so they never hide the
  // history below them (CORD-03 §3), up to Vector's 20 free pages.
  const loadOlderPresent = useCallback(async (): Promise<number> => {
    if (!hasMore || isLoadingOlder) return 0;
    for (let pass = 0; ; pass++) {
      const { shown, held } = await loadOlderPage();
      if (shown > 0 || !held || endReachedRef.current || pass >= MAX_HELD_PAGES) return shown;
    }
  }, [hasMore, isLoadingOlder, loadOlderPage]);

  const authGate = useCallback(
    (url: string) => whenAuthSettled(url, () => channel!.streams.map((s) => s.group)),
    [channel],
  );

  /** Older history below a detached run: the store first, then relays. */
  const loadOlderRun = useCallback(async (r: DetachedRun): Promise<number> => {
    if (r.exhausted || olderBusyRef.current.has(r.id)) return 0;
    olderBusyRef.current.add(r.id);
    const endLoad = beginOlderLoad();
    let controller: AbortController | undefined;
    const cursorKeyId = channelIdHex ?? "";
    let bottom = copyCursor(r.bottom)!;
    const lower = (rows: OpenedChat[]) => {
      mergeRows(rows);
      bottom = lowerCursor(bottom, rows)!;
      if (runRef.current?.id === r.id) setRun({ ...runRef.current, bottom: copyCursor(bottom)! });
    };
    try {
      // Before the page, as in `loadOlderPage`.
      const saved = await readStreamCursor(cursorKeyId);
      const page = await queryChannelPageBefore(community!.idHex, channelIdHex!, {
        until: bottom.until,
        skip: bottom.ids,
        limit: WINDOW_SIZE,
      });
      let added = page.events;
      lower(added);
      let exhausted = false;
      if (!page.full) {
        // Inside the synced region the store is whole down to `oldest`; below it only relays know.
        const inSynced = Boolean(saved?.oldest && bottom.until >= saved.oldest);
        if (inSynced && saved!.exhausted) exhausted = true;
        else {
          const relayRead = new AbortController();
          controller = relayRead;
          olderAbortsRef.current.add(relayRead);
          let writeFailed = false;
          const pendingWrites: Promise<boolean>[] = [];
          const older = await backfillStore(nostr, historyRelays(community!), channel!, relayRead.signal, {
            until: inSynced ? saved!.oldest : bottom.until,
            maxPages: LOAD_OLDER_MAX_PAGES,
            emptyOk: true,
            beforeRelay: authGate,
            onPage: async (events) => {
              if (relayRead.signal.aborted) return;
              const opened = await openChatBatch(events, channel!);
              if (opened.length === 0 || relayRead.signal.aborted) return;
              const stored = writeRumors(community!.idHex, opened);
              void stored.then((ok) => {
                if (!ok) writeFailed = true;
              });
              pendingWrites.push(stored);
              added = upsert(added, opened);
              lower(opened);
            },
          });
          if (relayRead.signal.aborted) return 0;
          exhausted = older.exhausted || (!older.failed && older.count === 0);
          // Only a read continuing the synced region down may extend it; below it, a
          // detached read would claim the unread gap above it as covered.
          if (inSynced) {
            void Promise.all(pendingWrites).then(() => {
              if (writeFailed) return;
              return updateStreamCursor(cursorKeyId, {
                oldest: older.coveredDownTo,
                exhausted: older.exhausted ? true : undefined,
              });
            });
          }
        }
      }
      if (runRef.current?.id === r.id) setRun({ ...runRef.current, bottom: copyCursor(bottom)!, exhausted });
      return countRows(added);
    } finally {
      olderBusyRef.current.delete(r.id);
      if (controller) olderAbortsRef.current.delete(controller);
      endLoad();
    }
  }, [nostr, community, channel, channelIdHex, mergeRows, setRun, authGate, beginOlderLoad]);

  /**
   * One window `[since, until]` above a detached run: the store where the sync
   * cursor vouches it holds the window whole, relays otherwise.
   */
  const readNewerWindow = useCallback(
    async (since: number, until: number, saved: StreamCursor | undefined, signal: AbortSignal): Promise<WindowRead<OpenedChat>> => {
      const local = await queryChannelWindow(community!.idHex, channelIdHex!, { since, until, limit: WINDOW_SIZE });
      const whole = Boolean(
        saved && saved.newest > 0 && until <= saved.newest && (saved.exhausted || (saved.oldest > 0 && since >= saved.oldest)),
      );
      if (whole) return { rows: local.events, complete: local.complete };
      let rows = local.events;
      const res = await backfillStore(nostr, historyRelays(community!), channel!, signal, {
        since,
        until,
        maxPages: NEWER_RELAY_PAGES,
        emptyOk: true,
        beforeRelay: authGate,
        onPage: async (events) => {
          if (signal.aborted) return;
          const opened = await openChatBatch(events, channel!);
          if (opened.length === 0 || signal.aborted) return;
          void writeRumors(community!.idHex, opened);
          rows = upsert(rows, opened);
        },
      });
      if (signal.aborted || res.failed) return { rows, complete: false, failed: true };
      return { rows, complete: res.reachedBottom && local.complete };
    },
    [nostr, community, channel, channelIdHex, authGate],
  );

  /**
   * Read forward from a detached run's top toward the present. Once the run
   * reaches the present's floor the gap is gone and the two become one.
   */
  const loadNewer = useCallback(async (): Promise<number> => {
    const r = runRef.current;
    if (!r || r.channelIdHex !== channelIdHex || newerBusyRef.current !== null) return 0;
    newerBusyRef.current = r.id;
    setIsLoadingNewer(true);
    const controller = new AbortController();
    newerAbortRef.current = controller;
    const cursorKeyId = channelIdHex ?? "";
    let added = 0;
    let top = r.top;
    try {
      const saved = await readStreamCursor(cursorKeyId);
      for (let pass = 0; pass < NEWER_PASSES; pass++) {
        // The present's floor, or (an empty present) the clock plus publisher skew.
        const ceiling = pageCursors.get(cursorKeyId)?.until ?? nowSecs() + 600;
        const res = await readForward<OpenedChat>({
          from: top + 1,
          ceiling,
          want: NEWER_WANT,
          span: NEWER_FIRST_SPAN_SECS,
          maxReads: NEWER_MAX_READS,
          read: (since, until) => readNewerWindow(since, until, saved, controller.signal),
          count: countRows,
          signal: controller.signal,
        });
        if (controller.signal.aborted || runRef.current?.id !== r.id) return 0;
        mergeRows(res.rows);
        if (res.coveredTo !== undefined) top = res.coveredTo;
        added += countRows(res.rows.filter((m) => m.createdAt <= top));
        if (top >= ceiling) {
          noteCursor(cursorKeyId, copyCursor(runRef.current.bottom));
          endReachedRef.current = runRef.current.exhausted;
          setHasMore(!endReachedRef.current);
          setRun(null);
          return added;
        }
        setRun({ ...runRef.current, top });
        if (res.failed || added > 0 || res.coveredTo === undefined) break;
      }
      return added;
    } finally {
      if (newerBusyRef.current === r.id) newerBusyRef.current = null;
      setIsLoadingNewer(false);
    }
  }, [channelIdHex, mergeRows, noteCursor, readNewerWindow, setRun]);

  const loadOlder = useCallback((): Promise<number> => {
    const r = runRef.current;
    return r && r.channelIdHex === channelIdHex ? loadOlderRun(r) : loadOlderPresent();
  }, [channelIdHex, loadOlderRun, loadOlderPresent]);

  const returnToPresent = useCallback(() => {
    newerAbortRef.current?.abort();
    setRun(null);
  }, [setRun]);

  // A timeline `/m/` target older than the present's floor opens a detached run
  // around it rather than paging the present down to it, newest first.
  const targetId = focus?.threadRoot ? undefined : focus?.messageId;
  const target = useMemo(
    () => (targetId ? raw.find((m) => m.rumorId === targetId && ROW_KINDS.has(m.kind)) : undefined),
    [raw, targetId],
  );
  // `cursorRev` re-reads the module-level cursor when it moves.
  const floor = useMemo(
    () => (cursorRev >= 0 && channelIdHex ? pageCursors.get(channelIdHex)?.until : undefined),
    [cursorRev, channelIdHex],
  );
  const needsRun = Boolean(
    target &&
      floor !== undefined &&
      target.createdAt < floor &&
      !(liveRun && target.createdAt >= liveRun.bottom.until && target.createdAt <= liveRun.top),
  );
  const buildingRef = useRef<string | null>(null);
  useEffect(() => {
    buildingRef.current = null;
  }, [channelIdHex]);
  useEffect(() => {
    if (!community || !channel || !channelIdHex || !target) return;
    if (liveRun && floor !== undefined && target.createdAt >= floor) {
      returnToPresent();
      return;
    }
    if (!needsRun || buildingRef.current === target.rumorId) return;
    buildingRef.current = target.rumorId;
    newerAbortRef.current?.abort();
    void (async () => {
      let rows: OpenedChat[] = [target];
      try {
        const page = await queryChannelPageBefore(community.idHex, channelIdHex, {
          until: target.createdAt,
          skip: new Set(),
          limit: RUN_CONTEXT,
        });
        rows = upsert(page.events, [target]);
      } catch { /* the target alone still opens the run */ }
      if (buildingRef.current !== target.rumorId) return;
      buildingRef.current = null;
      mergeRows(rows);
      setRun({
        id: ++detachedRunIds,
        channelIdHex,
        bottom: lowerCursor(undefined, rows)!,
        top: target.createdAt,
        exhausted: false,
      });
    })();
  }, [community, channel, channelIdHex, target, floor, liveRun, needsRun, mergeRows, setRun, returnToPresent]);

  // What the timeline may show: the detached run alone, else the present down to
  // its floor (a retained focus row below it would sit above a silent gap).
  const span = useMemo<TimelineSpan | undefined>(
    () => (liveRun ? { from: liveRun.bottom.until, to: liveRun.top } : floor !== undefined ? { from: floor } : undefined),
    [liveRun, floor],
  );

  const optimisticDeleted = useQuery<string[]>({
    queryKey: deletedKey(channelIdHex),
    // Populated imperatively via setQueryData; the no-op queryFn only silences a dev warning.
    queryFn: () => [],
    enabled: false,
    initialData: [],
  }).data;

  // Channel first-seen map: a flood fills WINDOW_SIZE, so every author in it
  // would look new (see `queryChannelFirstSeen`). One indexed read per open.
  const firstSeen = useQuery({
    ...channelFirstSeenQuery(community?.idHex, channelIdHex),
    enabled: !!community?.idHex && !!channelIdHex,
  }).data;

  const floodPolicy = useFloodPolicy();
  // Re-fold when the persisted quarantine warms or grows (see quarantineMemory.ts).
  const memoryRev = useSyncExternalStore(subscribeQuarantineMemory, quarantineMemoryRevision);

  // Lower bound on the room's age for the drown rule (FloodOptions.establishedSinceMs),
  // so a TOTAL nuke still folds. Oldest of: (1) oldest held root rotation
  // (unforgeable, often absent); (2) earliest store activity in `firstSeen`
  // (best-effort; evading it collapses the wave's timespan the pace gate reads).
  const establishedSinceMs = useMemo(() => establishedSince(community?.heldRoots, firstSeen), [community?.heldRoots, firstSeen]);

  // Rows wait for the Banlist (CORD-04 §4) so a snapshot or store read that
  // beats the control fold never paints a banned author.
  const moderated = moderation.ready ? raw : EMPTY_RAW;

  // Keyed per channel so a switch-back returns the cached fold.
  const folded: FoldedTimeline = useKeyedMemo(channelIdHex, () => {
    void memoryRev;
    void revealTick;
    const result = foldTimeline(moderated, moderation, {
      ...(readingUser?.pubkey !== undefined ? { self: readingUser.pubkey } : {}),
      ...(firstSeen ? { firstSeen } : {}),
      ...(establishedSinceMs !== undefined ? { establishedSinceMs } : {}),
      ...(pauseSince !== undefined ? { pauseSince } : {}),
      policy: floodPolicy,
      ...rules,
      ...(span?.to !== undefined ? { asOfMs: span.to * 1000 } : {}),
    });
    // Past sessions' verdicts keep yesterday's wall folded after a refresh
    // (none under a policy the reader relaxed; see quarantineMemory.ts).
    const remembered = community?.idHex && channelIdHex
      ? recallQuarantined(community.idHex, channelIdHex)
      : undefined;
    let quarantined = result.quarantined;
    if (remembered) {
      quarantined = new Set(quarantined);
      for (const id of remembered) quarantined.add(id);
      // Re-assert staff/self immunity over recalled verdicts.
      const immune = (a: string) => a === readingUser?.pubkey || Boolean(moderation?.isStaff?.(a));
      for (const m of result.messages) if (quarantined.has(m.rumorId) && immune(m.author)) quarantined.delete(m.rumorId);
    }
    const merged = quarantined === result.quarantined ? result : { ...result, quarantined };
    if (optimisticDeleted && optimisticDeleted.length > 0) {
      const hidden = new Set(optimisticDeleted);
      return { ...merged, messages: merged.messages.filter((m) => !hidden.has(m.rumorId)) };
    }
    return merged;
  }, [moderated, moderation, optimisticDeleted, readingUser?.pubkey, firstSeen, establishedSinceMs, pauseSince, rules, floodPolicy, community?.idHex, channelIdHex, memoryRev, revealTick, span?.to]);

  // A removed message's media leaves this device too: a moderator deleting it
  // (abuse, CSAM) shouldn't leave its plaintext in the decrypt cache.
  const removed = folded.removed;
  const survivors = folded.messages;
  useEffect(() => {
    for (const msg of removed) {
      // A forward elsewhere on the device (another channel, an older page) still shows it.
      const message = { id: msg.rumorId, tags: msg.tags, content: msg.content };
      void evictRemovedMessageMedia(message.id, message.tags, message.content, survivors, () => otherUsersOfMedia(getArmadaDB(), message));
    }
  }, [removed, survivors]);

  // Wake the fold when a held future-dated message (FUTURE_HOLD_MS) comes due;
  // nothing else re-renders this timeline for it.
  const nextRevealMs = folded.nextRevealMs;
  useEffect(() => {
    if (nextRevealMs === undefined) return;
    // Due once inside the tolerance (Vector `early.rs`); +1ms lands strictly past the fold's ceiling.
    const ms = nextRevealMs - FUTURE_HOLD_MS - clockNowMs() + 1;
    if (ms <= 0) {
      setRevealTick((n) => n + 1);
      return;
    }
    // Clamp to setTimeout's max, or far-future dates fire immediately.
    const t = setTimeout(() => setRevealTick((n) => n + 1), Math.min(ms, 2_147_483_647));
    return () => clearTimeout(t);
  }, [nextRevealMs]);

  // Persist verdicts (merge-only) whose evidence won't reload. PAUSE- and
  // Roster-collapsed ids are excluded: a merge-only memory would outlast the
  // pause, Timeout or permission that collapsed them (CORD-04 §8 "MUST NOT drop").
  useEffect(() => {
    if (!community?.idHex || !channelIdHex || folded.quarantined.size === 0) return;
    const entries: Array<[string, number]> = [];
    for (const m of moderated) {
      if (folded.quarantined.has(m.rumorId) && !folded.paused.has(m.rumorId) && !folded.ruled.has(m.rumorId)) entries.push([m.rumorId, m.ms]);
    }
    if (entries.length > 0) rememberQuarantined(community.idHex, channelIdHex, entries);
  }, [folded.quarantined, folded.paused, folded.ruled, moderated, community?.idHex, channelIdHex]);

  // Who this client has seen speak, and since when — the media hold's probation
  // clock (mediaTrust.ts). After the local read, so a channel isn't seeded empty.
  const sightingsRev = useSyncExternalStore(subscribeSightings, sightingsRevision);
  const localReadDone = !query.isPending && moderation.ready;
  useEffect(() => {
    if (!community?.idHex || !channelIdHex || !localReadDone) return;
    const observed: Array<[string, number]> = folded.messages.map((m) => [m.author, m.ms]);
    if (firstSeen) observed.push(...firstSeen);
    recordSightings(community.idHex, channelIdHex, observed);
  }, [folded.messages, firstSeen, localReadDone, community?.idHex, channelIdHex, sightingsRev]);

  // A focus target already in the window needs no lookup to paint, so opening a
  // thread from a visible row doesn't drop the timeline back to its skeleton.
  const focusMissing = useMemo(
    () => focusIds.length > 0 && focusIds.some((id) => !raw.some((m) => m.rumorId === id)),
    [focusIds, raw],
  );

  return {
    folded,
    /** The RAW rows, pre-fold; a Pin needs the Edit rumor itself (CORD-04 §7). */
    raw: moderated,
    // The LOCAL reads only (rows + control fold); network catch-up is sync
    // activity. Gated on `channel` since a disabled query stays `isPending` forever.
    isLoading:
      Boolean(channel) &&
      (query.isPending || !moderation.ready || (focusMissing && focusQuery.isPending) || needsRun),
    loadOlder,
    hasMore: liveRun ? !liveRun.exhausted : hasMore,
    isLoadingOlder,
    span,
    /** A detached run is shown: newer history is unread between it and the present. */
    hasNewer: Boolean(liveRun),
    loadNewer,
    isLoadingNewer,
    returnToPresent,
  };
}

interface WrapPublisher {
  relay(url: string): { event(event: NostrEvent, opts?: { signal?: AbortSignal }): Promise<unknown> };
}

/** NIP-01 machine-readable refusals: the relay answered, so a re-send won't change its mind. */
const NIP01_REFUSAL = /^(duplicate|pow|blocked|rate-limited|invalid|restricted|mute|error|auth-required):/;
/** Delay before re-sending a delivered wrap to the relays that never answered it. */
const SILENT_RELAY_RETRY_MS = 30_000;

/** Publishes keep running this long after the failed decision so a late ACK clears "failed". */
const LATE_ACK_GRACE_MS = 20_000;

/**
 * Broadcast a wrap, driving send status via `onStatus`: any accept clears it;
 * no accept within the budget sets "failed", but a LATE accept within the
 * grace window still clears it. Never throws.
 */
export function broadcastWrap(
  nostr: WrapPublisher,
  relays: string[],
  wrap: NostrEvent,
  method: string | undefined,
  onStatus: (status: SendStatus | undefined) => void,
  opts?: {
    /** Every relay that said OK (or `duplicate:`), trusted or not. */
    onAccept?: (url: string) => void;
    /** Whether a relay's OK alone clears the status; others only feed `onAccept`. */
    countsAsDelivered?: (url: string) => boolean;
  },
): void {
  if (relays.length === 0) {
    onStatus("failed");
    return;
  }
  const decisionMs = publishTimeoutMs(method);
  const hardMs = decisionMs + LATE_ACK_GRACE_MS;
  const started = Date.now();
  let accepted = false;
  let settled = 0;
  /** Relays that never answered (timeout, dead socket), as opposed to refusing it. */
  const silent: string[] = [];

  const decide = setTimeout(() => {
    if (!accepted) onStatus("failed");
  }, decisionMs);

  for (const url of relays) {
    void nostr
      .relay(url)
      .event(wrap, { signal: AbortSignal.timeout(hardMs) })
      // NIP-01 says a duplicate is OK true, but relays that answer false still HAVE it.
      .catch((reason) => {
        if (reason instanceof Error && /^duplicate:/.test(reason.message)) return;
        throw reason;
      })
      .then(() => {
        logSync("send", `wrap ${wrap.id.slice(0, 8)} → ${url}: accepted in ${sinceMs(started)}`);
        opts?.onAccept?.(url);
        if (opts?.countsAsDelivered && !opts.countsAsDelivered(url)) return;
        if (!accepted) {
          accepted = true;
          clearTimeout(decide);
          onStatus(undefined);
        }
      })
      .catch((reason) => {
        const message = reason instanceof Error ? reason.message : String(reason);
        if (!NIP01_REFUSAL.test(message)) silent.push(url);
        logSync("send", `wrap ${wrap.id.slice(0, 8)} → ${url}: FAILED (${message}) in ${sinceMs(started)}`);
      })
      .finally(() => {
        settled += 1;
        if (settled < relays.length) return;
        // All relays answered with no accept: fail now.
        if (!accepted) {
          clearTimeout(decide);
          onStatus("failed");
          return;
        }
        // Delivered, so nothing else will re-send it: give the relays that never
        // answered one more copy, as one accept may be a relay that drops it.
        if (silent.length > 0) {
          setTimeout(() => {
            for (const url of silent) {
              void nostr.relay(url).event(wrap, { signal: AbortSignal.timeout(hardMs) }).catch(() => undefined);
            }
          }, SILENT_RELAY_RETRY_MS);
        }
      });
  }
}

/**
 * Drive a visible send's outgoing record from `broadcastWrap`: any accept means
 * it landed; "failed" keeps the record (and its wrap) for Retry and the resume.
 */
/** (Re-)broadcast a recorded send's signed wrap under the outgoing-record callbacks. */
export function rebroadcastOutgoing(nostr: WrapPublisher & VerifyPool, rec: OutgoingRecord, method: string | undefined): void {
  if (!rec.wrap) return;
  putOutgoing(rec);
  const tracked = outgoingBroadcast(nostr, rec.rumorId, method);
  broadcastWrap(nostr, rec.relays, rec.wrap, method, tracked.onStatus, tracked);
}

export function outgoingBroadcast(nostr: WrapPublisher & VerifyPool, rumorId: string, method: string | undefined) {
  const acked: string[] = [];
  const rebroadcast = (rec: OutgoingRecord) => rebroadcastOutgoing(nostr, rec, method);
  return {
    onAccept: (url: string) => {
      acked.push(url);
      // A late accept joins a read-back already queued.
      if (getOutgoing(rumorId)?.verifyAt !== undefined) verifyOutgoing(nostr, rumorId, [url], rebroadcast);
    },
    countsAsDelivered: isRelayTrusted,
    onStatus: (status: SendStatus | undefined) => {
      if (status === undefined) {
        updateOutgoing(rumorId, { state: "verifying" });
        verifyOutgoing(nostr, rumorId, acked, rebroadcast);
      } else if (status === "failed") {
        failOutgoing(rumorId);
        // Only distrusted relays took it: shown failed until a read-back finds it.
        if (acked.length > 0) verifyOutgoing(nostr, rumorId, acked, rebroadcast);
      }
    },
  };
}

/**
 * Send one chat-plane rumor: insert optimistically, sign the seal (remote for
 * NIP-46), wrap under the CURRENT epoch key, broadcast fire-and-forget. A visible
 * rumor is tracked in `outgoing.ts` until a relay is seen to hold it.
 */
/** What a running Timeout refuses: posts and their changes, reactions, votes and edits, never a delete (Vector `refuse_while_timed_out`). */
const TIMEOUT_REFUSED_KINDS: ReadonlySet<number> = new Set([KIND_MESSAGE, KIND_COMMENT, KIND_REACTION, KIND_EDIT, KIND_POLL, KIND_POLL_VOTE, KIND_POST_STATE]);

/** The Join a post owed, by `viewer:community`, so sends before the Guestbook reads it back owe no second one. */
const owedJoins = new BoundedMap<string, number>({ name: "concord-owed-joins", max: 256 });

/**
 * Posting while the Guestbook holds this member's own Leave is rejoining: readers hold
 * everything they post until a Join ends the Leave (CORD-03 §1 Departures), so publish
 * one dated at the post. Never throws; the pending-join outbox retries it.
 */
function joinOnPost(nostr: JoinPublisher, community: Community, viewer: string, signer: StreamSigner, history: GuestbookHistory | undefined, atMs: number): void {
  const key = `${viewer}:${community.idHex}`;
  const pending = getPendingGuestbookJoin(viewer, community.idHex);
  const joinMs = joinOwedOnPost(history, viewer, atMs, pending?.ms ?? owedJoins.get(key));
  if (joinMs === undefined) return;
  // Accepted already: it ends the Leave once the Guestbook is read again.
  if (!pending && owedJoins.get(key) === joinMs) return;
  owedJoins.set(key, joinMs);
  logSync("guestbook", `${community.idHex.slice(0, 8)}: posting after our own Leave; publishing a Join`);
  queueGuestbookJoin({ viewer, communityIdHex: community.idHex, ms: joinMs });
  void attemptGuestbookJoin(nostr, community, signer, viewer);
}

export function useSendMessage(community: Community | undefined, channel: Channel | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const channelIdHex = channel?.idHex ?? null;
  // CORD-08 timer at send time; an unlanded fold reads as OFF (the signed tag governs).
  const { data: folded } = useControlFold(community);
  const timerSecs = messageExpirationOf(folded?.metadata);
  // The wrap's `p` is derived from the account key where held (CORD-01 §Deletions).
  const secret = useAccountSecret();
  // Timeouts bind under either roster; `history` matters only where a writer ledger exists.
  const { history, timeouts } = useGuestbook(community);

  type SendArgs = {
      content: string;
      /** 9 message (default), 7 reaction, 5 delete, 3302 edit, 1111 thread reply. */
      kind?: number;
      /**
       * Thread parent: makes this a NIP-22 kind-1111 comment ({@link buildConcordCommentTags}),
       * NOT a kind-9 `q` (reserved for NIP-C7 quote-replies).
       */
      replyTo?: { id: string; kind: number; pubkey: string; tags: string[][] };
      /** `e`-target for reactions / deletes / edits. */
      target?: string;
      /** Kind of the `e`-target for deletes and reactions (`k` tag); defaults to message. */
      targetKind?: number;
      /** NIP-25 `p` for reactions; on the encrypted rumor, so nothing leaks to relays. */
      targetPubkey?: string;
      /** Extra rumor tags appended verbatim (NIP-30 emoji, NIP-92 imeta, …). */
      extraTags?: string[][];
      /** Override the ms timestamp (edits keep the original's place). */
      ms?: number;
      /**
       * Override the NIP-40 deadline. A number pins it (edits keep the original's);
       * `null` pins none; `undefined` computes from the community timer.
       */
      expiration?: number | null;
      /** Skip the send budget (retries are recovery, not new content). */
      bypassRateLimit?: boolean;
  };

  const hookCommunity = community;
  const hookChannel = channel;
  /** `over`: the community and channel as they stand after a rotation, for the one restart. */
  const sendOnce = async (
    args: SendArgs,
    restarted: boolean,
    over?: { community: Community; channel: Channel },
  ): Promise<{ rumorId: string; wrap: NostrEvent | undefined }> => {
      const community = over?.community ?? hookCommunity;
      const channel = over?.channel ?? hookChannel;
      const {
        content,
        kind = KIND_MESSAGE,
        replyTo,
        target,
        targetKind,
        targetPubkey,
        extraTags,
        ms,
        expiration,
        bypassRateLimit,
      } = args;
      if (!user) throw new Error(t({ id: "useChannel.signInToSend", defaultMessage: "Sign in to send a message." }));
      if (!community || !channel) throw new Error(t({ id: "useChannel.noChannel", defaultMessage: "No channel selected." }));
      // CORD-02 §9: gated at publish because `canWrite` is undefined on first tick. Local and sticky.
      if ((await dissolvedAt(community.idHex)) !== undefined) {
        throw new Error(t({ id: "useChannel.dissolved", defaultMessage: "This community has been dissolved; it accepts no new messages." }));
      }

      const effectiveKind = replyTo ? KIND_COMMENT : kind;
      // Readers collapse what a timed-out member posts, reacts or edits (CORD-04 §8, Vector `refuse_while_timed_out`).
      const timeout = timeouts.get(user.pubkey);
      if (TIMEOUT_REFUSED_KINDS.has(effectiveKind) && timeoutRunning(timeout, clockNowMs())) {
        throw new Error(t(
          { id: "useChannel.timedOut", defaultMessage: "You're timed out here until {until}." },
          { until: new Date(timeout!.until * 1000).toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" }) },
        ));
      }
      // Readers wouldn't count it (CORD-04 §8, Vector `refuse_unless_reacting`).
      if (effectiveKind === KIND_REACTION && !reactsIn(folded, channel.idHex, user.pubkey)) {
        throw new Error(t({ id: "useTransport.reactDenied", defaultMessage: "You can't react in this channel" }));
      }
      // A vote rides like a reaction (Vector `send_poll_vote`).
      const voteDenied = () => new Error(t({ id: "useChannel.voteDenied", defaultMessage: "You can't vote in this channel." }));
      if (effectiveKind === KIND_POLL_VOTE && !reactsIn(folded, channel.idHex, user.pubkey)) throw voteDenied();
      // Rate-limit before the optimistic insert/seal so a block leaves nothing to
      // reconcile; backstop for paths the composer doesn't check.
      if (!bypassRateLimit && isRateLimitedKind(effectiveKind)) {
        const waitMs = consumeSend(community.idHex);
        if (waitMs > 0) throw new SendRateLimitError(waitMs);
      }
      // An honest client posts only where it holds Send Messages (CORD-04 §8), and comments only
      // where it holds Send Messages in Threads or manages the posts.
      const commentDenied = () => new Error(t({ id: "useChannel.cantComment", defaultMessage: "You can't comment in this channel." }));
      if (effectiveKind === KIND_COMMENT && folded && !mayCommentIn(folded, user.pubkey, channel.idHex)) throw commentDenied();
      if ((effectiveKind === KIND_MESSAGE || effectiveKind === KIND_POLL) && !sendsIn(folded, channel.idHex, user.pubkey)) {
        throw new Error(t({ id: "useChannel.cantSend", defaultMessage: "You can't send messages in this channel." }));
      }
      // In a restricted Channel a post lands at the live writer address, or not at all (Vector `send_group`).
      const at = sendTarget(channel.current.group, effectiveKind, folded, community.id, channel.idHex, user.pubkey, history);
      if (!at) {
        if (effectiveKind === KIND_POLL_VOTE) throw voteDenied();
        if (effectiveKind === KIND_COMMENT) throw commentDenied();
        throw new Error(effectiveKind === KIND_REACTION
          ? t({ id: "useTransport.reactDenied", defaultMessage: "You can't react in this channel" })
          : t({ id: "useChannel.writersOnly", defaultMessage: "Only this channel's writers can post here." }));
      }
      const sendGroup = at.group;
      const effectiveMs = ms ?? clockNowMs();
      // A fresh write only: an edit keeps its original's date, which no Join can reach back to.
      if (ms === undefined && user.pubkey !== community.owner) joinOnPost(nostr, community, user.pubkey, user.signer, history, effectiveMs);
      const tags: string[][] = [...channelBindingTags(channel.idHex, channel.current.epoch)];
      if (replyTo) tags.push(...buildConcordCommentTags(replyTo));
      if (target) tags.push(["e", target]);
      // NIP-25 `p` on the encrypted rumor, never the wrap.
      if (kind === KIND_REACTION && targetPubkey) tags.push(["p", targetPubkey]);
      // NIP-09/NIP-25 `k`: the target's kind (CORD-03), `1111` for a thread reply.
      if ((kind === KIND_DELETE || kind === KIND_REACTION || kind === KIND_POST_STATE) && target) tags.push(["k", String(targetKind ?? KIND_MESSAGE)]);
      if (extraTags) tags.push(...extraTags.filter(([name]) => name !== "client"));
      // NIP-89, inside the encryption; recorded with the rest so a retry rebuilds the same rumor.
      const client = clientTag();
      if (client) tags.push([...client]);
      // CORD-08 §2: durable chat rumors (not deletes/notices) sign a NIP-40
      // deadline; the wrap repeats it so relays purge ciphertext. Override wins.
      const timed = expiration !== undefined ? (expiration ?? undefined) : chatExpiresAt(effectiveKind, effectiveMs, timerSecs);
      // A comment never outlives what it answers (Vector `comment_expiry`).
      const parentExpiry = replyTo && expirationOf(replyTo.tags);
      const expiresAt = parentExpiry === undefined ? timed : Math.min(parentExpiry, timed ?? parentExpiry);
      if (expiresAt !== undefined) tags.push(["expiration", String(expiresAt)]);
      tags.push(...at.tags);

      const rumor: NostrRumor = buildRumor({ kind: effectiveKind, content, tags, pubkey: user.pubkey, ms: effectiveMs });
      // Render immediately, before the (possibly remote) seal; failures flip to "failed".
      const isVisible = effectiveKind === KIND_MESSAGE || effectiveKind === KIND_COMMENT || effectiveKind === KIND_POLL;
      const opened: OpenedChat = {
        rumorId: rumor.id,
        author: user.pubkey,
        kind: effectiveKind,
        content,
        tags,
        ms: effectiveMs,
        createdAt: rumor.created_at,
        // Placeholders until sealed; not persisted before then.
        wrapId: "",
        streamPk: sendGroup.pk,
        sealKind: KIND_SEAL_ENCRYPTED,
        seal: {
          id: "",
          pubkey: user.pubkey,
          kind: KIND_SEAL_ENCRYPTED,
          content: "",
          tags: [],
          created_at: rumor.created_at,
          sig: "",
        },
        channelIdHex: channel.idHex,
        epoch: channel.current.epoch,
      };
      const record: OutgoingRecord | undefined = isVisible
        ? {
            rumorId: rumor.id,
            viewer: user.pubkey,
            communityIdHex: community.idHex,
            channelIdHex: channel.idHex,
            kind: effectiveKind,
            content,
            tags,
            ms: effectiveMs,
            createdAt: rumor.created_at,
            epoch: String(channel.current.epoch),
            state: "signing",
            relays: community.relays,
            updatedAt: Date.now(),
          }
        : undefined;
      if (record) {
        // Only a local key answers inside the grace; a remote signer's send is written now.
        putOutgoing(record, true, { deferPersist: user.method === "nsec" });
        queryClient.setQueryData<OpenedChat[]>(channelKey(channelIdHex), (old) => upsert(old, [opened]));
      }

      logSync("send", `sealing rumor ${rumor.id.slice(0, 8)} (kind ${effectiveKind}) — signer: ${user.method}`);
      const sealStarted = Date.now();
      let seal: NostrEvent;
      try {
        seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, sendGroup, user.signer);
      } catch (err) {
        logSync("send", `sealing ${rumor.id.slice(0, 8)} FAILED in ${sinceMs(sealStarted)}: ${err instanceof Error ? err.message : String(err)}`);
        if (record) {
          failOutgoing(rumor.id);
          return { rumorId: rumor.id, wrap: undefined };
        }
        throw err; // reactions/edits/deletes: callers own the rollback
      }
      // A rotation (or dissolution) may have landed while the seal was signed: the
      // route was chosen before it, and a wrap at the old address reaches whoever the
      // rotation cut. Recheck against the community as it stands now (#04).
      const freshCommunity = cachedCommunity(queryClient, user.pubkey, community.idHex);
      const freshChannel = freshCommunity && channelsView(freshCommunity, folded).find((c) => c.idHex === channel.idHex);
      const stillAt = freshCommunity
        ? freshChannel && sendTarget(freshChannel.current.group, effectiveKind, folded, freshCommunity.id, channel.idHex, user.pubkey, history)
        : at;
      const dissolvedNow = (await dissolvedAt(community.idHex)) !== undefined;
      if (dissolvedNow || !stillAt || stillAt.group.pk !== sendGroup.pk) {
        logSync("send", `${rumor.id.slice(0, 8)}: channel keys changed while sealing; ${!restarted && !dissolvedNow && stillAt ? "sending again" : "not sent"}`);
        if (!restarted && !dissolvedNow && stillAt) {
          if (record) {
            discardOutgoing(rumor.id);
            queryClient.setQueryData<OpenedChat[]>(channelKey(channelIdHex), (old) => old?.filter((r) => r.rumorId !== rumor.id));
          }
          return sendOnce({ ...args, bypassRateLimit: true }, true, { community: freshCommunity!, channel: freshChannel! });
        }
        if (record) {
          failOutgoing(rumor.id);
          return { rumorId: rumor.id, wrap: undefined };
        }
        throw new Error(t({ id: "useChannel.keysChanged", defaultMessage: "This channel's keys changed while sending. Try again." }));
      }
      logSync("send", `sealed ${rumor.id.slice(0, 8)} in ${sinceMs(sealStarted)} — wrapping + broadcasting to ${community.relays.length} relay(s)`);
      const ephemeralSk = await sendWrapOwner(secret, sendGroup.pk, rumor.id);
      const wrap = await wrapSeal(seal, sendGroup, {
        ...(expiresAt !== undefined ? { expiration: expiresAt } : {}),
        ephemeralSk,
      });

      // The wrap is authored by the stream key, so mark it ours before its push arrives.
      await markOwnWebPushEvent(wrap.id);

      const sealed: OpenedChat = { ...opened, seal, wrapId: wrap.id, streamPk: wrap.pubkey };
      if (record) putOutgoing({ ...record, state: "sending", wrap });
      queryClient.setQueryData<OpenedChat[]>(channelKey(channelIdHex), (old) => replaceRow(old, sealed));
      // Persist so a mid-flight refresh keeps it (and self-deletes apply via NIP-09).
      writeRumors(community.idHex, [sealed], { local: true });

      if (record) {
        const tracked = outgoingBroadcast(nostr, rumor.id, user.method);
        broadcastWrap(nostr, community.relays, wrap, user.method, tracked.onStatus, tracked);
      } else {
        broadcastWrap(nostr, community.relays, wrap, user.method, () => undefined);
      }

      return { rumorId: rumor.id, wrap: wrap as NostrEvent | undefined };
  };

  return useMutation({ mutationFn: (args: SendArgs) => sendOnce(args, false) });
}

export function useMessageActions(community: Community | undefined, channel: Channel | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  // Own Grant head, which a moderation delete cites (CORD-04 §5).
  const { data: folded } = useControlFold(community);
  const channelIdHex = channel?.idHex ?? null;
  const { mutateAsync: send } = useSendMessage(community, channel);
  const secret = useAccountSecret();

  // Re-broadcast under the SAME rumor id so a slow-ACKed original dedupes:
  // the recorded wrap verbatim when sealed, else re-seal (`buildRumor`
  // reproduces the id from the ms-less tags). Visible kinds only.
  const resend = useCallback(
    (msg: OpenedChat) => {
      if (!user || !community || !channel) return;
      const prior = getOutgoing(msg.rumorId);
      const record: OutgoingRecord = prior ?? {
        rumorId: msg.rumorId,
        viewer: user.pubkey,
        communityIdHex: community.idHex,
        channelIdHex: channel.idHex,
        kind: msg.kind,
        content: msg.content,
        tags: withoutMsTag(msg.tags),
        ms: msg.ms,
        createdAt: msg.createdAt,
        epoch: String(msg.epoch),
        state: "failed",
        relays: community.relays,
        updatedAt: Date.now(),
      };
      void (async () => {
        try {
          let wrap = record.wrap;
          if (!wrap) {
            // A post committed to a writer epoch goes back out at that epoch's address (Vector `writer_keys_at`).
            const wepoch = record.tags.find((t) => t[0] === "wepoch")?.[1];
            const writer = wepoch !== undefined ? writerKeyAt(community.idHex, channel.idHex, folded?.writers?.get(channel.idHex), Number(wepoch)) : undefined;
            if (wepoch !== undefined && !writer) throw new Error("writer key gone");
            const group = writer ? writerGroup(writer, channel.current.group) : channel.current.group;
            let seal = msg.seal && msg.seal.sig ? msg.seal : undefined;
            if (!seal) {
              putOutgoing({ ...record, state: "signing" }, true, { deferPersist: user.method === "nsec" });
              const rumor = buildRumor({
                kind: record.kind,
                content: record.content,
                tags: record.tags,
                pubkey: user.pubkey,
                ms: record.ms,
              });
              seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, group, user.signer);
            }
            // Mirror the rumor's NIP-40 onto the re-wrap (CORD-08 §2).
            const expTag = record.tags.find((t) => t[0] === "expiration")?.[1];
            const expiration = expTag !== undefined && /^[0-9]+$/.test(expTag) ? Number(expTag) : undefined;
            const ephemeralSk = await sendWrapOwner(secret, group.pk, msg.rumorId);
            wrap = await wrapSeal(seal, group, {
              ...(expiration !== undefined ? { expiration } : {}),
              ephemeralSk,
            });
            await markOwnWebPushEvent(wrap.id);
            // Persist so a mid-flight refresh keeps it.
            writeRumors(community.idHex, [{ ...msg, seal, wrapId: wrap.id, streamPk: wrap.pubkey }], { local: true });
            queryClient.setQueryData<OpenedChat[]>(channelKey(channelIdHex), (old) =>
              replaceRow(old, { ...msg, seal, wrapId: wrap!.id, streamPk: wrap!.pubkey }),
            );
          }
          // A manual retry starts the read-back over.
          putOutgoing({ ...record, state: "sending", wrap, verifyAt: undefined, acked: undefined, verifyAttempts: 0 });
          const tracked = outgoingBroadcast(nostr, record.rumorId, user.method);
          broadcastWrap(nostr, community.relays, wrap, user.method, tracked.onStatus, tracked);
        } catch {
          failOutgoing(record.rumorId);
        }
      })();
    },
    [nostr, user, community, channel, channelIdHex, queryClient, secret, folded],
  );

  /** The row to act on: the cached one, else the record (an unsealed send restored after a reload). */
  const rowFor = useCallback(
    (id: string): OpenedChat | undefined => {
      const cached = (queryClient.getQueryData<OpenedChat[]>(channelKey(channelIdHex)) ?? []).find((m) => m.rumorId === id);
      if (cached) return cached;
      const rec = getOutgoing(id);
      return rec && rec.channelIdHex === channelIdHex ? recordToRow(rec) : undefined;
    },
    [queryClient, channelIdHex],
  );

  const retry = useCallback(
    (id: string) => {
      if (!user || !community || !channel) return;
      const msg = rowFor(id);
      if (!msg) return;
      // `broadcastWrap` re-asserts "failed" only if this attempt finds no relay too.
      if (msg.epoch === channel.current.epoch) {
        resend(msg);
        return;
      }
      // The epoch rotated, retiring the id's binding: re-send as a fresh rumor.
      // Comments keep their NIP-22 thread tags (minus the channel binding `send` re-adds).
      const isComment = msg.kind === KIND_COMMENT;
      // Strip `expiration` and `ms` too; the re-send computes fresh ones.
      const threadTags = isComment
        ? msg.tags.filter(([n]) => n !== "channel" && n !== "epoch" && n !== "expiration" && n !== "ms")
        : undefined;
      queryClient.setQueryData<OpenedChat[]>(channelKey(channelIdHex), (old = []) =>
        old.filter((m) => m.rumorId !== id),
      );
      discardOutgoing(id);
      void removeRumors(community.idHex, [id]).catch(() => undefined);
      void send({
        content: msg.content,
        kind: msg.kind,
        extraTags: threadTags,
        // A failed burst must not exhaust the budget for retrying it.
        bypassRateLimit: true,
      }).catch(() => undefined);
    },
    [user, community, channel, channelIdHex, queryClient, send, resend, rowFor],
  );

  // Gone from the screen, the record and the store: it never reached a relay,
  // so a stored copy would come back after a reload looking sent.
  const discard = useCallback(
    (id: string) => {
      queryClient.setQueryData<OpenedChat[]>(channelKey(channelIdHex), (old = []) =>
        old.filter((m) => m.rumorId !== id),
      );
      discardOutgoing(id);
      if (community) void removeRumors(community.idHex, [id]).catch(() => undefined);
    },
    [queryClient, channelIdHex, community],
  );

  const deleteMessage = useCallback(
    (id: string) => {
      if (!user || !community || !channel) return;
      // Deleting someone else's message cites the Grant (CORD-04 §5) so stale
      // peers can verify; self-deletes never cite.
      const target = (queryClient.getQueryData<OpenedChat[]>(channelKey(channelIdHex)) ?? [])
        .find((m) => m.rumorId === id);
      const moderating = Boolean(target && target.author !== user.pubkey);
      const citation = moderating ? citationFor(community, folded, user.pubkey) : undefined;
      queryClient.setQueryData<string[]>(deletedKey(channelIdHex), (old = []) =>
        old.includes(id) ? old : [...old, id],
      );
      void (async () => {
        // Asked first: scrubbing the relay copy for a delete that can't be sent splits what
        // readers see, as in a Locked Channel without a write right (CORD-03 §1).
        if (!sendTarget(channel.current.group, KIND_DELETE, folded, community.id, channel.idHex, user.pubkey)) throw new Error("this delete can't be sent here");
        // One's own message leaves the relays too, with its edits (they carry its text), by the
        // derived wrap owner; only then may the in-plane delete expire (CORD-01 §Deletions).
        let expiration: number | null = null;
        if (target && !moderating && (await canScrub(secret, id))) {
          const rows = queryClient.getQueryData<OpenedChat[]>(channelKey(channelIdHex)) ?? [];
          const edits = rows.filter((m) => m.kind === KIND_EDIT && m.author === user.pubkey && m.tags.some((t) => t[0] === "e" && t[1] === id));
          const addresses = channel.streams.filter((st) => st.epoch === target.epoch).map((st) => st.group);
          const scrubbed = await scrubOwnWraps(
            {
              query: (url, filters, signal) => nostr.relay(url).query(filters, { signal }),
              publish: (url, event, signal) => nostr.relay(url).event(event, { signal }),
            },
            community.relays,
            addresses.length > 0 ? addresses : [channel.current.group],
            [id, ...edits.map((e) => e.rumorId)],
            secret,
          ).catch(() => ({ byOwner: false, byPlane: false }));
          const scrubAt = nowSecs();
          const exp = target.tags.find((t) => t[0] === "expiration")?.[1];
          expiration = scrubbedDeleteExpiry(scrubbed, exp && /^[0-9]+$/.test(exp) ? Number(exp) : undefined, scrubAt);
        }
        await send({
          content: "",
          kind: KIND_DELETE,
          target: id,
          targetKind: target?.kind,
          extraTags: citation ? [citationToTag(citation)] : undefined,
          expiration,
        });
      })().catch(() => {
        // Couldn't publish; unhide.
        queryClient.setQueryData<string[]>(deletedKey(channelIdHex), (old = []) => old.filter((d) => d !== id));
      });
    },
    [user, community, channel, channelIdHex, queryClient, send, folded, secret, nostr],
  );

  return { retry, discard, deleteMessage };
}

/** Send status by rumor id for one channel, from the persisted outgoing records. */
export function useSendStatus(channel: Channel | undefined): SendStatusMap {
  const { user } = useCurrentUser();
  const viewer = user?.pubkey;
  const channelIdHex = channel?.idHex ?? null;
  return useSyncExternalStore(subscribeOutgoing, () => outgoingStatusMap(viewer, channelIdHex));
}
