import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQueries } from "@tanstack/react-query";

import { clockNowMs } from "@/lib/relayClock";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useMutedPubkeys } from "@/hooks/useMuteList";
import { useCommunityRumors } from "@/concord/hooks/useCommunityRumors";
import { quarantinedIn } from "@/concord/lib/floodCluster";
import { useFloodPolicy } from "@/concord/hooks/useFloodPolicy";
import {
  quarantineMemoryRevision,
  recallQuarantined,
  rememberQuarantined,
  subscribeQuarantineMemory,
} from "@/concord/lib/quarantineMemory";
import { KIND_DELETE, KIND_MESSAGE } from "@/concord/lib/kinds";
import { FUTURE_HOLD_MS, FUTURE_HORIZON_MS } from "@/concord/lib/stream";
import type { ChatModeration, OpenedChat } from "@/concord/lib/chat";
import type { Channel, Community } from "@/concord/lib/types";
import { channelFirstSeenQuery, establishedSince, useChatModeration } from "@/concord/hooks/useChannel";
import {
  concordArrivalsChannelRev,
  concordAt,
  readConcordArrivals,
  subscribeConcordArrivals,
  type ConcordArrival,
} from "@/concord/lib/concordArrivals";
import { concordReadKey, useReadStateActions, useReadStateSelect } from "@/hooks/useReadState";
import type { ReadStateMap } from "@/contexts/ReadStateContext";
import type { GitTimelineActivity } from "@/lib/gitActivity";
import { hasEveryoneMention } from "@/concord/lib/everyoneMention";
import { sentDuringMembership } from "@/concord/lib/membershipFloor";
import { useCommunityEntry } from "@/concord/hooks/useCommunityList";
import { isTitledPost } from "@/concord/lib/forum";
import { showsAsFeed, useForumAsChatIds } from "@/concord/lib/forumPresentation";
import { recallUnreadScan, rememberUnreadScan } from "@/concord/lib/unreadSnapshot";

const NO_GIT: ReadonlyMap<string, readonly GitTimelineActivity[]> = new Map();

function* authorsIn(byChannel: ReadonlyMap<string, readonly OpenedChat[]>): Iterable<string> {
  const seen = new Set<string>();
  for (const rumors of byChannel.values()) {
    for (const r of rumors) {
      if (seen.has(r.author)) continue;
      seen.add(r.author);
      yield r.author;
    }
  }
}

/** Per-channel unread summary (mirrors NIP-29's `GroupUnread`). */
export interface ConcordUnread {
  /** Newest unread message's created_at, unix SECONDS. */
  latest: number;
  /** Any unread message p-tags the current user. */
  mention: boolean;
}

/**
 * Per-channel unread state, derived purely from {@link useCommunityRumors} and
 * the shared read-state map (key `c2:<channelIdHex>`, synced via NIP-78). A
 * channel is unread when its newest non-self kind-9 is newer than that stamp —
 * in a forum shown as its feed, its newest TITLED post, the only kind-9 shown there.
 * `byChannel[id]` present ⇒ unread.
 */
export function useConcordUnread(
  community: Community | undefined,
  channels: Channel[],
  // Shared default: a fresh Map per render would invalidate the memo below.
  gitByChannel: ReadonlyMap<string, readonly GitTimelineActivity[]> = NO_GIT,
  active = false,
): {
  byChannel: Record<string, ConcordUnread>;
  markRead: (channelIdHex: string, timestamp: number) => void;
  getLastRead: (channelIdHex: string) => number;
} {
  const communityIdHex = community?.idHex;
  const { user } = useCurrentUser();
  const pubkey = user?.pubkey;
  const { mutedPubkeys } = useMutedPubkeys();
  // This scan reads the raw store, so the Banlist must be applied here too (CORD-04 §4).
  // Passive by DEFAULT: ambient callers are mounted per joined community, and an
  // active resolve fans out a control sweep for each. The page opts in explicitly.
  const { banned, canMentionEveryone, pingsByRole, holdsPost, isStaff } = useChatModeration(community, active);
  const joinedAtMs = useCommunityEntry(communityIdHex)?.added_at;
  const { getLastRead: storedLastRead, markRead: sharedMarkRead } = useReadStateActions();

  const channelSig = channels.map((c) => c.idHex).join(",");
  const channelIds = useMemo(() => channels.map((c) => c.idHex), [channelSig]); // eslint-disable-line react-hooks/exhaustive-deps
  const forumAsChat = useForumAsChatIds();
  const feedSig = channels.filter((c) => showsAsFeed(c, forumAsChat)).map((c) => c.idHex).join(",");
  const feedChannels = useMemo(() => new Set(feedSig ? feedSig.split(",") : []), [feedSig]);

  const { byChannel: rumorsByChannel, loaded: rumorsLoaded } = useCommunityRumors(communityIdHex, channelIds);

  // Re-derive when the persisted quarantine memory warms or grows; after a
  // refresh it is what keeps a flood's badges from coming back.
  const memoryRev = useSyncExternalStore(subscribeQuarantineMemory, quarantineMemoryRevision);
  const floodPolicy = useFloodPolicy();

  // Messages that arrived live well off their sender's date count by their arrival.
  // Subscribed to this community's channels only: a fact elsewhere re-renders nothing here,
  // and one here re-scans only its own channel (`arrivalsRev` on the cached scan).
  const arrivalsSig = useSyncExternalStore(subscribeConcordArrivals, () => {
    let sig = "";
    for (const idHex of channelIds) sig += `${concordArrivalsChannelRev(idHex)},`;
    return sig;
  });
  // One map per account, filled in place as facts arrive.
  const [arrivals, setArrivals] = useState<{ self: string; map: ReadonlyMap<string, ConcordArrival> }>();
  useEffect(() => {
    if (!pubkey) return;
    let live = true;
    void readConcordArrivals(pubkey).then((map) => {
      if (live) setArrivals((prev) => (prev?.self === pubkey && prev.map === map ? prev : { self: pubkey, map }));
    });
    return () => {
      live = false;
    };
  }, [pubkey]);

  // Staff never fold. Keyed on the staff among these authors, so a control-fold
  // re-render doesn't change the quarantine cache key.
  const staffSig = useMemo(() => {
    let sig = "";
    if (isStaff) for (const author of authorsIn(rumorsByChannel)) if (isStaff(author)) sig += `${author},`;
    return sig;
  }, [rumorsByChannel, isStaff]);
  const staff = useMemo(() => {
    const set = new Set(staffSig.split(",").filter(Boolean));
    return (author: string) => set.has(author);
  }, [staffSig]);

  // Window-only verdicts pick the channels worth a first-seen read. Without it every
  // author arrives inside the window, so a crowd of regulars resuming after a lull
  // reads as a cohort; the verdict that counts is the one with the timeline's context.
  const suspectSig = useMemo(() => {
    const ids: string[] = [];
    for (const [idHex, rumors] of rumorsByChannel) {
      if (quarantinedIn(rumors, pubkey, staff, floodPolicy).size > 0) ids.push(idHex);
    }
    return ids.sort().join(",");
  }, [rumorsByChannel, pubkey, staff, floodPolicy]);
  const suspects = useMemo(() => (suspectSig ? suspectSig.split(",") : []), [suspectSig]);
  // No interval here: mounted per rail community, a 5-minute poll re-read every suspect
  // channel and re-scanned its community each time. A changed batch re-judges with the
  // context in hand; the open timeline keeps the shared entry fresh.
  const firstSeenReads = useQueries({
    queries: suspects.map((idHex) => ({
      ...channelFirstSeenQuery(communityIdHex, idHex),
      enabled: Boolean(communityIdHex),
      refetchInterval: false as const,
    })),
  });
  const firstSeenSig = firstSeenReads.map((r) => r.dataUpdatedAt).join(",");
  const firstSeenByChannel = useMemo(() => {
    const out = new Map<string, ReadonlyMap<string, number>>();
    suspects.forEach((idHex, i) => {
      const data = firstSeenReads[i]?.data;
      if (data) out.set(idHex, data);
    });
    return out;
  }, [suspects, firstSeenSig]); // eslint-disable-line react-hooks/exhaustive-deps
  const heldRoots = community?.heldRoots;

  /** The channel's verdict: with its first-seen once read, else the window's (held back meanwhile). */
  const quarantineFor = useCallback((idHex: string, rumors: readonly OpenedChat[]) => {
    const firstSeen = firstSeenByChannel.get(idHex);
    if (!firstSeen) return quarantinedIn(rumors, pubkey, staff, floodPolicy);
    return quarantinedIn(rumors, pubkey, staff, floodPolicy, { firstSeen, establishedSinceMs: establishedSince(heldRoots, firstSeen) });
  }, [firstSeenByChannel, pubkey, staff, floodPolicy, heldRoots]);

  // Remember what the badge path detected so a refresh can't resurrect it, but only
  // verdicts reached with the first-seen context. Merge-only, so it never
  // un-remembers the timeline fold's verdicts.
  useEffect(() => {
    if (!communityIdHex) return;
    for (const [idHex, rumors] of rumorsByChannel) {
      if (!firstSeenByChannel.has(idHex)) continue;
      const quarantined = quarantineFor(idHex, rumors);
      if (quarantined.size === 0) continue;
      const entries: Array<[string, number]> = [];
      for (const r of rumors) if (quarantined.has(r.rumorId)) entries.push([r.rumorId, r.ms]);
      if (entries.length > 0) rememberQuarantined(communityIdHex, idHex, entries);
    }
  }, [communityIdHex, rumorsByChannel, firstSeenByChannel, quarantineFor]);

  // Subscribed to this community's stamps only: the read-state changes on every markRead
  // anywhere, and the rail mounts one of these per community.
  const readKeys = useMemo(
    () => [...new Set([...channelIds, ...rumorsByChannel.keys()])].map(concordReadKey),
    [channelIds, rumorsByChannel],
  );
  const selectReadSig = useCallback((map: ReadStateMap) => {
    let sig = "";
    for (const key of readKeys) sig += `${map[key] ?? 0},`;
    return sig;
  }, [readKeys]);
  const readSig = useReadStateSelect(selectReadSig);

  // The per-channel scan is the expensive half and ignores read state, so it's
  // cached per channel; a markRead then costs a comparison per channel. A scan
  // that skipped a future-dated message is redone when its time comes.
  const scanDeps = useMemo(
    () => ({ pubkey, mutedPubkeys, banned, canMentionEveryone, pingsByRole, holdsPost, joinedAtMs, communityIdHex, memoryRev, quarantineFor, arrivals: arrivals?.map }),
    [pubkey, mutedPubkeys, banned, canMentionEveryone, pingsByRole, holdsPost, joinedAtMs, communityIdHex, memoryRev, quarantineFor, arrivals?.map],
  );
  const scanCacheRef = useRef(new Map<string, ChannelScan>());

  // Stable identities while unchanged, so a channel row re-renders only with its own badge.
  const previousRef = useRef<Record<string, ConcordUnread>>({});

  const byChannel = useMemo<Record<string, ConcordUnread>>(() => {
    void readSig;
    void arrivalsSig;
    const cache = scanCacheRef.current;
    const now = clockNowMs();
    const next: Record<string, ConcordUnread> = {};
    for (const [idHex, rumors] of rumorsByChannel) {
      const git = gitByChannel.get(idHex);
      const feedOnly = feedChannels.has(idHex);
      const arrivalsRev = concordArrivalsChannelRev(idHex);
      let scan = cache.get(idHex);
      if (
        !scan || scan.rumors !== rumors || scan.git !== git || scan.deps !== scanDeps
        || scan.feedOnly !== feedOnly || now + FUTURE_HOLD_MS >= scan.heldUntilMs
        || scan.arrivalsRev !== arrivalsRev
      ) {
        scan = { ...scanChannel(idHex, rumors, git, scanDeps, feedOnly), arrivalsRev };
        cache.set(idHex, scan);
      }
      const lastRead = storedLastRead(concordReadKey(idHex));
      if (scan.latest > lastRead) next[idHex] = { latest: scan.latest, mention: scan.latestMention > lastRead };
    }
    // Until the store is read (after the boot gate), badge from the last launch's scans.
    if (!rumorsLoaded && pubkey) {
      for (const idHex of channelIds) {
        if (rumorsByChannel.has(idHex)) continue;
        const remembered = recallUnreadScan(pubkey, idHex);
        if (!remembered) continue;
        const lastRead = storedLastRead(concordReadKey(idHex));
        if (remembered[0] > lastRead) next[idHex] = { latest: remembered[0], mention: remembered[1] > lastRead };
      }
    }
    for (const idHex of cache.keys()) if (!rumorsByChannel.has(idHex)) cache.delete(idHex);
    const previous = previousRef.current;
    let same = Object.keys(previous).length === Object.keys(next).length;
    for (const [idHex, entry] of Object.entries(next)) {
      const old = previous[idHex];
      if (old && old.latest === entry.latest && old.mention === entry.mention) next[idHex] = old;
      else same = false;
    }
    const result = same ? previous : next;
    previousRef.current = result;
    return result;
  }, [rumorsByChannel, readSig, storedLastRead, gitByChannel, scanDeps, feedChannels, arrivalsSig, rumorsLoaded, pubkey, channelIds]);

  // What the next launch badges from. Callers passing git activity don't write, so the
  // rail's and the page's scans of one channel don't take turns overwriting each other.
  const remembers = gitByChannel === NO_GIT;
  useEffect(() => {
    if (!remembers || !rumorsLoaded || !pubkey) return;
    const cache = scanCacheRef.current;
    for (const idHex of channelIds) {
      const scan = cache.get(idHex);
      rememberUnreadScan(pubkey, idHex, scan?.latest ?? 0, scan?.latestMention ?? 0);
    }
  }, [remembers, rumorsLoaded, pubkey, channelIds, byChannel, rumorsByChannel, scanDeps, feedChannels, arrivalsSig]);

  const markRead = useCallback(
    (channelIdHex: string, timestamp: number) => {
      if (timestamp <= 0) return;
      sharedMarkRead(concordReadKey(channelIdHex), timestamp);
    },
    [sharedMarkRead],
  );

  // A new identity when this community's stamps move, so callers memoizing on it recompute.
  const getLastRead = useCallback(
    (channelIdHex: string) => (void readSig, storedLastRead(concordReadKey(channelIdHex))),
    [storedLastRead, readSig],
  );

  return useMemo(() => ({ byChannel, markRead, getLastRead }), [byChannel, markRead, getLastRead]);
}

export interface ScanDeps {
  pubkey: string | undefined;
  mutedPubkeys: ReadonlySet<string>;
  banned: ReadonlySet<string>;
  canMentionEveryone: ((author: string, channelIdHex: string) => boolean) | undefined;
  pingsByRole: ((author: string, content: string, tags: string[][]) => boolean) | undefined;
  holdsPost: ChatModeration["holdsPost"];
  /** When this membership began (ms); nothing earlier is a mention. */
  joinedAtMs: number | undefined;
  communityIdHex: string | undefined;
  memoryRev: number;
  /** The channel's flood verdict (see the hook); its identity changes with any of its inputs. */
  quarantineFor: (idHex: string, rumors: readonly OpenedChat[]) => Set<string>;
  /** Recorded live arrivals by rumor id (`concordArrivals.ts`); a message counts from the later. */
  arrivals?: ReadonlyMap<string, ConcordArrival>;
}

/** One channel's unread inputs, before read state is applied. */
export interface ChannelScan {
  rumors: OpenedChat[];
  git: readonly GitTimelineActivity[] | undefined;
  deps: ScanDeps;
  /** Scanned as the forum feed: only titled posts count. */
  feedOnly: boolean;
  /** Newest countable message (or git activity), unix seconds. */
  latest: number;
  /** Newest countable message that mentions the viewer, unix seconds. */
  latestMention: number;
  /** The earliest `ms` of a message held back as future-dated, or Infinity. */
  heldUntilMs: number;
  /** The channel's arrival-fact revision it read (`concordArrivalsChannelRev`); filled by the hook. */
  arrivalsRev?: number;
}

export function scanChannel(
  idHex: string,
  rumors: OpenedChat[],
  git: readonly GitTimelineActivity[] | undefined,
  deps: ScanDeps,
  feedOnly: boolean,
): ChannelScan {
  const { pubkey, mutedPubkeys, banned, canMentionEveryone, pingsByRole, holdsPost, joinedAtMs, communityIdHex, quarantineFor, arrivals } = deps;
  // A visual flood renders as ONE collapsed row, so its members don't badge.
  // A community PAUSE is deliberately not mirrored: few messages arrive post-pause.
  // Memoized on the batch's identity, so a readState recompute never re-runs the fold.
  const quarantined = quarantineFor(idHex, rumors);
  const remembered = communityIdHex ? recallQuarantined(communityIdHex, idHex) : undefined;
  // Fold self-deletes: the store's NIP-09 pass only fires within one write batch,
  // so a later-batch delete leaves its target stored, and a deleted newest message
  // would pin a badge no open can clear. Self-deletes only (no roster needed).
  const authorById = new Map<string, string>();
  for (const r of rumors) authorById.set(r.rumorId, r.author);
  const selfDeleted = new Set<string>();
  for (const r of rumors) {
    if (r.kind !== KIND_DELETE) continue;
    for (const [n, v] of r.tags) {
      if (n === "e" && v && authorById.get(v) === r.author) selfDeleted.add(v);
    }
  }
  let latest = 0;
  let latestMention = 0;
  // One clock for the whole scan, so the hold boundary can't split mid-loop.
  const holdCeilingMs = clockNowMs() + FUTURE_HOLD_MS;
  let heldUntilMs = Infinity;
  for (const r of rumors) {
    if (r.kind !== KIND_MESSAGE) continue;
    // The feed lists titled posts only; untitled chatter there is never seen.
    if (feedOnly && !isTitledPost(r)) continue;
    if (r.author === pubkey) continue; // never unread from self
    // ...nor a future-dated message the timeline holds (FUTURE_HOLD_MS).
    if (r.ms > holdCeilingMs) {
      // Past the hour's horizon it isn't held, and nothing waits on it (CORD-03 §3).
      if (r.ms <= holdCeilingMs - FUTURE_HOLD_MS + FUTURE_HORIZON_MS) heldUntilMs = Math.min(heldUntilMs, r.ms);
      continue;
    }
    // ...nor from someone muted (the timeline won't render it).
    if (mutedPubkeys.has(r.author)) continue;
    // ...nor from a banned one: the fold drops their events entirely.
    if (banned.has(r.author)) continue;
    // ...nor a post a restricted Channel holds (CORD-03 §1).
    if (holdsPost?.(r, idHex)) continue;
    // ...nor a message its author has since deleted (same reasoning).
    if (selfDeleted.has(r.rumorId)) continue;
    if (quarantined.has(r.rumorId)) continue;
    if (remembered?.has(r.rumorId)) continue;
    const at = concordAt(r, arrivals);
    if (at > latest) latest = at;
    const mentionsViewer = sentDuringMembership(r.ms, joinedAtMs) && (
      r.tags.some(([n, v]) => n === "p" && v === pubkey)
      || (hasEveryoneMention(r.content) && Boolean(canMentionEveryone?.(r.author, idHex)))
      || Boolean(pingsByRole?.(r.author, r.content, r.tags))
    );
    if (at > latestMention && mentionsViewer) {
      latestMention = at;
    }
  }
  for (const activity of git ?? []) {
    const author = activity.type === "ticket-opened"
      ? activity.ticket.author
      : activity.type === "comment"
        ? activity.comment.author
        : activity.type === "ci-run"
          ? activity.run.author
          : activity.status.author;
    if (author === pubkey || mutedPubkeys.has(author)) continue;
    if (activity.createdAt > latest) latest = activity.createdAt;
  }
  return { rumors, git, deps, feedOnly, latest, latestMention, heldUntilMs };
}
