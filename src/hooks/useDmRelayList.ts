import { useNostr } from "@nostrify/react";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";

import { accountDataRelays, effectiveDmRelays, selfStateRelays } from "@/contexts/AppContext";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useEventStore } from "@/hooks/useEventStore";
import { useKnownDmPeers } from "@/hooks/useKnownDmPeers";
import { useNostrPublish } from "@/hooks/useNostrPublish";
import {
  newestCanonicalSelfList,
  readStoredCanonicalSelfLists,
} from "@/lib/canonicalSelfList";
import { anonymousRelays } from "@/lib/anonymousRelays";
import { queryIndexers, type IndexerQuery } from "@/lib/indexerLookup";
import { normalizeRelayUrl } from "@/lib/platform";
import { keepFoundInbox, unansweredInbox, type PeerInbox } from "@/lib/nip17/peerInbox";

export { confirmedWithoutInbox, type PeerInbox } from "@/lib/nip17/peerInbox";
import {
  KIND_RELAY_LIST,
  newestRelayList,
  parseRelayList,
  queryExplicitRelaysWithStatus,
  uniqueRelayUrls,
} from "@/lib/nip65";

import type { NostrEvent } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";
import { t } from "@/i18n";
import { nowSecs } from "@/lib/relayClock";

/** NIP-17 DM relay list: a plain replaceable event whose `relay` tags hold the URLs. */
export const KIND_DM_RELAYS = 10050;

export function parseDmRelays(event: { tags: string[][] } | undefined): string[] {
  if (!event) return [];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const [name, url] of event.tags) {
    if (name !== "relay" || !url) continue;
    const n = normalizeRelayUrl(url);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    urls.push(n);
  }
  return urls;
}

export interface DmRelayListQuery {
  event: NostrRumor | null;
  relays: string[];
  /** True only when every current self-state relay completed the wire read. */
  wireReady?: boolean;
  /** Some relay answered (or a list is known): enough to configure push, not to prune. */
  configReady?: boolean;
}

type DmRelayQueryClient = Parameters<typeof queryExplicitRelaysWithStatus>[0];

/**
 * Per-round budget: the rounds are sequential, and a shared deadline would let a slow app
 * relay starve the round that looks beyond the app relays.
 */
const DISCOVERY_ROUND_MS = 6000;

/** Newest kind-10050 event for one peer, using NIP-01 replaceable ordering. */
function newestDmRelayList(events: NostrEvent[], peer: string): NostrEvent | undefined {
  return events
    .filter((event) => event.kind === KIND_DM_RELAYS && event.pubkey === peer)
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
}

/** Read a peer's kind 10050 off `relays`; the newest wins, and silence leaves it unconfirmed. */
async function readInboxFrom(
  nostr: DmRelayQueryClient,
  peer: string,
  relays: readonly string[],
  signal: AbortSignal,
): Promise<{ newest: NostrEvent | undefined; allAnswered: boolean }> {
  const read = await queryExplicitRelaysWithStatus(
    nostr,
    relays,
    [{ kinds: [KIND_DM_RELAYS], authors: [peer], limit: 1 }],
    signal,
  );
  return { newest: newestDmRelayList(read.events, peer), allAnswered: allAnswered(relays, read.answered) };
}

/** Every relay asked answered; asking none proves nothing. */
function allAnswered(asked: readonly string[], answered: readonly string[]): boolean {
  const got = new Set(answered);
  return asked.length > 0 && asked.every((url) => got.has(url));
}

/**
 * Discover a peer's NIP-17 inbox: query configured discovery relays independently, then
 * (only when `followPeerRelays`) the peer's NIP-65 write relays; newest event wins, and a
 * newer empty list is authoritative.
 * `followPeerRelays` is a disclosure decision: dialing peer-named relays answers NIP-42 with
 * the viewer's key, revealing IP + pubkey to them. Without it, the relays not asked are
 * returned as `unasked`, for a send to read anonymously.
 * `indexers` is asked alongside: our relays often hold nothing by someone from another app.
 */
export async function discoverDmRelaysFor(
  nostr: DmRelayQueryClient,
  peer: string,
  discoveryRelays: Iterable<string>,
  signal: AbortSignal,
  { followPeerRelays, indexers }: { followPeerRelays: boolean; indexers?: IndexerQuery },
): Promise<PeerInbox> {
  const round = () => AbortSignal.any([signal, AbortSignal.timeout(DISCOVERY_ROUND_MS)]);

  const asked = uniqueRelayUrls(discoveryRelays);
  const filters = [
    { kinds: [KIND_DM_RELAYS], authors: [peer], limit: 1 },
    { kinds: [KIND_RELAY_LIST], authors: [peer], limit: 1 },
  ];
  const [discovery, indexed] = await Promise.all([
    queryExplicitRelaysWithStatus(nostr, asked, filters, round()),
    indexers?.(filters, round()).catch(() => undefined),
  ]);
  const found = [...discovery.events, ...(indexed?.events ?? [])].filter((event) => event.pubkey === peer);

  const relayList = newestRelayList(found);
  const peerWriteRelays = relayList
    ? uniqueRelayUrls(parseRelayList(relayList).filter((relay) => relay.write).map((relay) => relay.url))
        .filter((url) => !asked.includes(url))
    : [];
  const peerRead = followPeerRelays && peerWriteRelays.length > 0
    ? await readInboxFrom(nostr, peer, peerWriteRelays, round())
    : undefined;

  const newest = newestDmRelayList(
    [...found, ...(peerRead?.newest ? [peerRead.newest] : [])],
    peer,
  );
  if (newest) return { relays: parseDmRelays(newest), confirmed: true };
  const confirmed = allAnswered(asked, discovery.answered)
    && (!peerRead || peerRead.allAnswered)
    // With no relay list either, the indexers are the last place to have pointed to one.
    && (!!relayList || !indexers || (indexed?.answered.length ?? 0) > 0);
  const fallback = relayList ? fallbackRelays(relayList) : [];
  return {
    relays: [],
    confirmed,
    // A stranger's list often lives only on their own relays, never on ours.
    ...(!followPeerRelays && peerWriteRelays.length > 0 ? { unasked: peerWriteRelays } : {}),
    ...(fallback.length > 0 ? { fallback } : {}),
  };
}

/** Most of someone's NIP-65 relays a message sent without an inbox goes to: they choose the list's length. */
const MAX_FALLBACK_RELAYS = 4;

/** Their read relays, else whatever they list. */
function fallbackRelays(relayList: NostrEvent): string[] {
  const listed = parseRelayList(relayList);
  const read = listed.filter((relay) => relay.read);
  return uniqueRelayUrls((read.length > 0 ? read : listed).map((relay) => relay.url)).slice(0, MAX_FALLBACK_RELAYS);
}

/**
 * A stranger's inbox, read at SEND time off the write relays discovery didn't dial, over
 * connections that answer no NIP-42 challenge: the relays they named learn the sender's IP,
 * never their pubkey. A send dials the found inbox anyway; a relay that wants AUTH to serve
 * the list leaves the answer unconfirmed rather than "no inbox".
 */
export async function readPeerInboxAnonymously(
  anonymous: DmRelayQueryClient,
  peer: string,
  inbox: PeerInbox,
  signal: AbortSignal,
): Promise<PeerInbox> {
  if (inbox.relays.length > 0 || !inbox.unasked?.length) return inbox;
  const read = await readInboxFrom(anonymous, peer, inbox.unasked, signal);
  if (read.newest) return { relays: parseDmRelays(read.newest), confirmed: true };
  return {
    relays: [],
    confirmed: inbox.confirmed && read.allAnswered,
    ...(inbox.fallback ? { fallback: inbox.fallback } : {}),
  };
}

/** The user's NIP-17 DM relay list (kind 10050), read and written by Settings. */
export function useDmRelayList() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const eventStore = useEventStore();
  const queryClient = useQueryClient();

  const queryKey = ["dm-relay-list", user?.pubkey];

  const query = useQuery<DmRelayListQuery>({
    queryKey,
    enabled: !!user?.pubkey,
    queryFn: async ({ signal }) => {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
      const selfRelays = uniqueRelayUrls(
        selfStateRelays(config, user!.pubkey),
      ).sort();
      const [wireRead, stored] = await Promise.all([
        queryExplicitRelaysWithStatus(
          nostr,
          selfRelays,
          [{ kinds: [KIND_DM_RELAYS], authors: [user!.pubkey], limit: 1 }],
          deadline,
        ),
        readStoredCanonicalSelfLists(
          eventStore,
          user!.pubkey,
          [KIND_DM_RELAYS],
          deadline,
        ),
      ]);
      const cached = queryClient.getQueryData<DmRelayListQuery>(queryKey);
      const event = newestCanonicalSelfList(
        [
          ...wireRead.events,
          ...stored.events,
          ...(cached?.event ? [cached.event] : []),
        ],
        user!.pubkey,
        KIND_DM_RELAYS,
      ) ?? null;
      const answered = new Set(wireRead.answered);
      return {
        event,
        relays: parseDmRelays(event ?? undefined),
        // A missing relay may hold a newer event, so this snapshot can't authorize pruning.
        wireReady: selfRelays.length > 0
          && selfRelays.every((relay) => answered.has(relay)),
        configReady: answered.size > 0 || event !== null,
      };
    },
    staleTime: 60_000,
  });

  const publish = useMutation({
    mutationFn: async (relays: string[]) => {
      if (!user) throw new Error(t({ id: "useDmRelayList.notLoggedIn", defaultMessage: "Not logged in" }));
      const urls = relays
        .map((r) => normalizeRelayUrl(r))
        .filter((r): r is string => !!r);
      const targets = uniqueRelayUrls(selfStateRelays(config, user.pubkey)).sort();
      const deadline = AbortSignal.timeout(8_000);
      const [response, stored] = await Promise.all([
        queryExplicitRelaysWithStatus(
          nostr,
          targets,
          [{ kinds: [KIND_DM_RELAYS], authors: [user.pubkey], limit: 1 }],
          deadline,
        ),
        readStoredCanonicalSelfLists(
          eventStore,
          user.pubkey,
          [KIND_DM_RELAYS],
          deadline,
        ),
      ]);
      if (response.answered.length === 0) {
        throw new Error(
          t({ id: "useDmRelayList.unconfirmed", defaultMessage: "Could not confirm your current DM relay list; no changes were published" }),
        );
      }
      const cached = queryClient.getQueryData<DmRelayListQuery>(queryKey);
      const answered = new Set(response.answered);
      const wireReady = targets.length > 0
        && targets.every((relay) => answered.has(relay));
      const prev = newestCanonicalSelfList(
        [
          ...response.events,
          ...stored.events,
          ...(cached?.event ? [cached.event] : []),
        ],
        user.pubkey,
        KIND_DM_RELAYS,
      ) ?? null;
      const tags = [
        ...(prev?.tags.filter(([name]) => name !== "relay" && name !== "client") ?? []),
        ...urls.map((url) => ["relay", url]),
      ];
      const createdAt = prev
        ? Math.max(nowSecs(), prev.created_at + 1)
        : nowSecs();

      await publishEvent({
        kind: KIND_DM_RELAYS,
        content: prev?.content ?? "",
        tags,
        created_at: createdAt,
        prev: prev ?? undefined,
        relays: response.answered,
        inheritPendingTargets: false,
        onSigned: (event) => {
          queryClient.setQueryData<DmRelayListQuery>(queryKey, {
            event,
            relays: urls,
            wireReady,
            configReady: true,
          });
        },
      });
      // A partial read must not stay fresh as though it authorized pruning; refetch now.
      if (!wireReady) {
        void queryClient.invalidateQueries({ queryKey });
      }
      return urls;
    },
  });

  return {
    relays: query.data?.relays ?? [],
    event: query.data?.event ?? null,
    isLoading: query.isLoading,
    /**
     * Whether the relay set is an authoritative result; `isLoading` is also false after an
     * error, which must not become an authoritative empty set.
     */
    isReady: query.data?.wireReady === true,
    /** Enough to configure push from: one silent relay must not hold it back (#20). */
    configReady: query.data?.wireReady === true || query.data?.configReady === true,
    hasList: (query.data?.relays.length ?? 0) > 0,
    refetch: query.refetch,
    publish: publish.mutateAsync,
  };
}

/**
 * Another user's kind-10050 inbox relays. Follows their NIP-65 write relays only for
 * KNOWN peers. `[]` when none; callers fall back to their own DM relays.
 */
export function useDmRelaysFor(peer: string | undefined): string[] {
  const peers = useMemo(() => (peer ? [peer] : []), [peer]);
  const byPeer = useDmRelaysForAll(peers);
  return byPeer.get(peer ?? "") ?? EMPTY_RELAYS;
}

/** Stable identity for peerless renders. */
const EMPTY_RELAYS: string[] = [];

/** How long a looked-up inbox stands: an unconfirmed "none" is asked again sooner. */
const INBOX_STALE_MS = 5 * 60 * 1000;
const UNCONFIRMED_INBOX_STALE_MS = 30_000;

/** A lookup this recent that got no answer is routed on as it is, rather than asked again. */
const UNANSWERED_RETRY_AFTER_MS = 5000;

const UNKNOWN_INBOX: PeerInbox = { relays: [], confirmed: false };
const EMPTY_INBOXES: ReadonlyMap<string, PeerInbox> = new Map();

function inboxMap(data: Record<string, PeerInbox> | undefined): ReadonlyMap<string, PeerInbox> {
  return data ? new Map(Object.entries(data)) : EMPTY_INBOXES;
}

export interface PeerInboxes {
  /** Each peer's inbox once looked up; empty while the first lookup runs. */
  byPeer: ReadonlyMap<string, PeerInbox>;
  /**
   * Every peer's inbox, waiting for a lookup still running: a send that read `byPeer`
   * mid-lookup reached only the sender's own relays. A stored answer is taken as it stands
   * (and asked again behind it when stale); `fresh` waits for a new one. `forSend` also reads
   * a stranger's own relays ({@link readPeerInboxAnonymously}), since the send is about to
   * contact them.
   */
  resolve: (opts?: { fresh?: boolean; forSend?: boolean }) => Promise<ReadonlyMap<string, PeerInbox>>;
}

/**
 * Every recipient's NIP-17 inbox, keyed by pubkey (a group sends one wrap per inbox).
 * Resolved concurrently under one key; `followPeerRelays` stays per peer — see
 * {@link discoverDmRelaysFor}.
 */
export function usePeerInboxes(peers: readonly string[]): PeerInboxes {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { isKnown } = useKnownDmPeers();
  const discoveryRelays = useMemo(
    () => uniqueRelayUrls([
      ...accountDataRelays(config, user?.pubkey),
      ...effectiveDmRelays(config),
    ]),
    [config, user?.pubkey],
  );
  const relayKey = discoveryRelays.join(",");

  // Sorted for one cache entry per set; known-flags included so a promoted peer re-runs
  // discovery.
  const targets = useMemo(
    () => [...new Set(peers)].filter(Boolean).sort(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [peers.join(",")],
  );
  const knownKey = targets.map((peer) => (isKnown(peer, false) ? "1" : "0")).join("");

  const options = useMemo(() => {
    const queryKey = ["dm-relay-list", "peers", targets.join(","), relayKey, knownKey] as const;
    return queryOptions({
      queryKey,
      staleTime: (query) =>
        Object.values(query.state.data ?? {}).every((inbox) => inbox.confirmed)
          ? INBOX_STALE_MS
          : UNCONFIRMED_INBOX_STALE_MS,
      // Deliberately NOT React Query's `signal`: reading it cancels the query on unmount and
      // discards the result. Rounds are already bounded by DISCOVERY_ROUND_MS.
      queryFn: async (): Promise<Record<string, PeerInbox>> => {
        const signal = new AbortController().signal;
        const previous = queryClient.getQueryData<Record<string, PeerInbox>>(queryKey);
        const settled = await Promise.all(
          targets.map(async (peer, index) => {
            const inbox = await discoverDmRelaysFor(nostr, peer, discoveryRelays, signal, {
              followPeerRelays: knownKey[index] === "1",
              indexers: queryIndexers,
            }).catch(() => UNKNOWN_INBOX);
            return [peer, keepFoundInbox(previous?.[peer], inbox)] as const;
          }),
        );
        return Object.fromEntries(settled);
      },
    });
  }, [nostr, queryClient, targets, discoveryRelays, relayKey, knownKey]);

  const query = useQuery({ ...options, enabled: targets.length > 0 });

  // Read by `resolve`, so its identity holds across renders.
  const lookupRef = useRef({ options, empty: targets.length === 0 });
  lookupRef.current = { options, empty: targets.length === 0 };

  const resolve = useCallback(
    async ({ fresh = false, forSend = false }: { fresh?: boolean; forSend?: boolean } = {}) => {
      const { options: current, empty } = lookupRef.current;
      if (empty) return EMPTY_INBOXES;
      const answeredAt = queryClient.getQueryState(current.queryKey)?.dataUpdatedAt ?? 0;
      const stored = answeredAt > 0 && Date.now() - answeredAt > UNANSWERED_RETRY_AFTER_MS;
      let data = fresh
        ? await queryClient.fetchQuery({ ...current, staleTime: 0 })
        : await queryClient.ensureQueryData({ ...current, revalidateIfStale: true });
      // A send doesn't route on an older lookup that got no answer: it asks again, once, first.
      if (forSend && !fresh && stored && Object.values(data).some((inbox) => unansweredInbox(inbox) && !inbox.unasked?.length)) {
        data = await queryClient.fetchQuery({ ...current, staleTime: 0 });
      }
      const strangers = Object.entries(data).filter(
        ([, inbox]) => inbox.relays.length === 0 && (inbox.unasked?.length ?? 0) > 0,
      );
      if (!forSend || strangers.length === 0) return inboxMap(data);

      const anonymous = anonymousRelays();
      try {
        const signal = AbortSignal.timeout(DISCOVERY_ROUND_MS);
        const read = await Promise.all(
          strangers.map(async ([peer, inbox]) =>
            [peer, await readPeerInboxAnonymously(anonymous, peer, inbox, signal).catch(() => inbox)] as const),
        );
        const merged = { ...data, ...Object.fromEntries(read) };
        queryClient.setQueryData(current.queryKey, merged);
        return inboxMap(merged);
      } finally {
        void anonymous.close();
      }
    },
    [queryClient],
  );

  const byPeer = useMemo(() => inboxMap(query.data), [query.data]);
  return useMemo(() => ({ byPeer, resolve }), [byPeer, resolve]);
}

/** {@link usePeerInboxes}' relays alone, for readers that need no answer about a missing list. */
export function useDmRelaysForAll(peers: readonly string[]): Map<string, string[]> {
  const { byPeer } = usePeerInboxes(peers);
  return useMemo(
    () => new Map([...byPeer].map(([peer, inbox]) => [peer, inbox.relays])),
    [byPeer],
  );
}
