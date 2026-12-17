/**
 * Concord channel history sync — the `c2:` sync-topic handler. The wire delivers
 * LIVE wraps; this pulls history the wire's `since` window never covered (cold
 * opens, offline gaps) as a three-pass relay round into the rumor store. The sync
 * scheduler decides WHEN; this module only knows HOW.
 *
 * A round needs context the topic string can't carry (pool, relays, stream keys),
 * registered first via {@link setChannelSyncContext}; a run without it fails loudly
 * so the scheduler retries. Results reach the UI via `writeRumors`' bus ring.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import { openChatBatch } from "@/concord/lib/chat";
import { SealWalk } from "@/concord/lib/sealWalk";
import { KIND_WRAP } from "@/concord/lib/kinds";
import { noteChatWrapsSeen, processedPlaneWraps, unseenPlaneWraps, whenAuthSettled } from "@/concord/lib/planeSync";
import { authorsReadableOn } from "@/concord/lib/streamAuth";
import {
  CHAT_ROW_KINDS,
  clearStreamExhausted,
  prioritizeStreamCursor,
  queryChannelRumors,
  queryChannelRumorsByIds,
  readStreamCursor,
  resetStreamCursor,
  updateStreamCursor,
  writeRumors,
  type StreamBridge,
} from "@/concord/lib/rumorStore";
import type { Channel, Community } from "@/concord/lib/types";
import { isRelayUnreachable } from "@/lib/relayHealth";
import { perfMark } from "@/lib/perf";
import { beginSyncTask } from "@/lib/syncActivity";
import { t } from "@/i18n/intl";
import { invalidateSyncTopic, registerSyncTopic } from "@/sync/syncManager";
import { activeScopeId } from "@/wire/activation";
import { emitWireScopes } from "@/wire/bus";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { nowSecs } from "@/lib/relayClock";

/** Minimal relay-capable Nostr client the round needs (batcher-backed). */
interface NostrLike {
  relay(url: string): {
    query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrEvent[]>;
    /** Like `query`, but rejects when the relay CLOSEs the REQ (the batcher's relay handles). */
    queryStrict?(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrEvent[]>;
  };
}

/** Relay backfill page size. */
const BACKFILL_PAGE = 50;
/**
 * A full page's oldest second may hold more wraps than the page returned, and `until`
 * can't page inside a second: the next page re-reads that second alone up to this many.
 */
const BACKFILL_TIE_LIMIT = 500;
/** EOSE race grace once the fastest relay returns a page. */
const BACKFILL_EOSE_GRACE_MS = 500;
/**
 * Older-history pages per round; the saved cursor resumes the rest later or on
 * `loadOlder`.
 */
const BACKFILL_MAX_PAGES = 20;
/** Pages per `loadOlder` scroll-up when the local store is exhausted. */
export const LOAD_OLDER_MAX_PAGES = 6;
/** Older-history pages a background round reads; deeper history is the scroll-up's job. */
const ROUND_OLDER_PAGES = 2;
/** Overlap behind the saved `newest` for the newest pass (publisher clock skew; CORD-01: no backdating). */
const NEWEST_OVERLAP_SECS = 10 * 60;
/** How far ahead of the clock a wrap's `created_at` may still become a cursor. */
const MAX_CURSOR_AHEAD_SECS = 10 * 60;
/**
 * Relays older history is paged from. A community's wraps are published to all
 * its relays, so the rest return the same pages again.
 */
const HISTORY_RELAYS = 2;

/** The relays to page a community's older history from: its first reachable few. */
export function historyRelays(community: Pick<Community, "relays">): string[] {
  const live = community.relays.filter((url) => !isRelayUnreachable(url));
  return (live.length > 0 ? live : community.relays).slice(0, HISTORY_RELAYS);
}

/**
 * Floor between two rounds for one channel, and the freshness stamp's max age
 * for a standing view. Durable in KV, so a quick switch-and-back is a store read.
 */
export const CHANNEL_SYNC_MIN_INTERVAL_MS = 30_000;
export const CHANNEL_SYNC_STALE_AFTER_MS = 5 * 60_000;

/**
 * The relay filter for one channel page — ONE filter, so the single per-relay
 * `until` cursor stays a sound frontier.
 *
 * `authors` is the only unforgeable relay-side dimension. Retired streams are
 * asked for until history is verifiably swept to the bottom, then
 * (`freezeRetired`) dropped entirely; the local store is the archive from then on
 * (CORD-03 §3). Not split into a live + `until`-capped retired filter: two
 * filters sharing one cursor would skip the newer filter's unread region.
 */
export function channelFilters(
  channel: Channel,
  opts: { limit: number; cursor?: number; since?: number; freezeRetired?: boolean },
): NostrFilter[] {
  return pageFilters(channel, opts).filters;
}

/** One page's filters, and for a gated read address (CORD-03 §1) where its stretch ends. */
interface PageFilters {
  filters: NostrFilter[];
  /** The read planes' own filter: their addresses, and the second its stretch reaches down to. */
  read?: { authors: ReadonlySet<string>; floor: number };
  /** Nothing is left of the read address above the seal at this cursor: below, it is read by id. */
  sealed: boolean;
  /** Some address was left out for this relay (a relay gating reads by author): its page is not every relay's. */
  narrowed?: true;
}

/**
 * {@link channelFilters}, where a Locked Channel's read address is read only in the
 * stretches it took things in (Vector `read_range`): never inside a quiet span, never
 * below the seal. Its writer addresses page as ever, in a filter of their own.
 */
function pageFilters(
  channel: Channel,
  opts: { limit: number; cursor?: number; since?: number; freezeRetired?: boolean; relay?: string },
): PageFilters {
  const gate = channel.readGate;
  let reads: string[] = [];
  let others: string[] = [];
  for (const s of channel.streams) {
    if (s.retiredAt !== undefined && opts.freezeRetired) continue;
    (gate && !s.writer ? reads : others).push(s.group.pk);
  }
  // A relay gating reads by author refuses a page naming one this device can't AUTH as.
  let narrowed = false;
  if (opts.relay !== undefined) {
    const [r, o] = [authorsReadableOn(opts.relay, reads), authorsReadableOn(opts.relay, others)];
    narrowed = r.length < reads.length || o.length < others.length;
    [reads, others] = [r, o];
  }
  const narrow = narrowed ? { narrowed: true as const } : {};
  const filter = (authors: string[], until: number | undefined, since: number | undefined): NostrFilter => ({
    kinds: [KIND_WRAP],
    authors,
    limit: opts.limit,
    ...(until !== undefined ? { until } : {}),
    ...(since !== undefined ? { since } : {}),
  });
  const filters = others.length > 0 ? [filter(others, opts.cursor, opts.since)] : [];
  if (!gate || reads.length === 0) return { filters, sealed: false, ...narrow };
  const topMs = opts.cursor === undefined ? nowSecs() * 1000 + 999 : opts.cursor * 1000 + 999;
  const range = gate.range(topMs);
  if (!range) return { filters, sealed: true, ...narrow };
  const floor = Math.floor(range[0] / 1000);
  const since = Math.max(opts.since ?? 0, floor);
  const until = range[1] < topMs ? Math.floor(range[1] / 1000) : opts.cursor;
  if (until !== undefined && since > until) return { filters, sealed: false, ...narrow };
  filters.push(filter(reads, until, since > 0 ? since : undefined));
  return { filters, read: { authors: new Set(reads), floor }, sealed: false, ...narrow };
}

/**
 * Backfill wraps with `until` pagination and per-relay cursors (a relay ignoring
 * `until` is culled after one non-progressing page). Returns oldest/newest
 * `created_at`, collected wraps, whether history is exhausted, and whether any
 * relay FAILED — failure must never count as exhaustion or advance a cursor past
 * the failed region. `since` bounds a pass from below (the bridge pass).
 *
 * Kind-1059 wraps are never mirrored into `armada-events`
 * (`NostrBatcher.cacheEvents` drops gift wraps); only decrypted rumors persist.
 */
export async function backfillStore(
  nostr: NostrLike,
  relays: string[],
  channel: Channel,
  signal: AbortSignal,
  opts: {
    until?: number;
    since?: number;
    maxPages?: number;
    freezeRetired?: boolean;
    /** Per-relay gate before its page; `signal` aborts once the page is settled without it. */
    beforeRelay?: (url: string, signal: AbortSignal) => Promise<void>;
    /** Consume each page's wraps as it lands (so the timeline paints progressively) instead of accumulating. */
    onPage?: (events: NostrEvent[]) => Promise<void>;
    /**
     * After each page, the timestamp down to which EVERY still-paging relay has been
     * read. Not called once any relay has failed.
     */
    onProgress?: (coveredDownTo: number) => Promise<void>;
    /** An all-empty answer is conclusive (a `since`-bounded read of a quiet channel). */
    emptyOk?: boolean;
    /** Asked before each page after the first, with the pages read; `false` ends the read short of `maxPages`. */
    more?: (pagesRead: number) => boolean;
    /** Wrap ids already stored: a seal walk hands them out without fetching them again. */
    known?: (wrapId: string) => boolean;
  } = {},
): Promise<BackfillResult> {
  const maxPages = opts.maxPages ?? BACKFILL_MAX_PAGES;
  let oldest: number | undefined;
  let newest: number | undefined;
  // `tie`: the second just above `cursor`, which a full page may have cut short, re-read on
  // the next page; `tieIds` the wraps of it that page already returned. Coverage still ends
  // at `cursor + 1`: every caller resumes with an inclusive `until`, re-reading that second.
  type Paging = { url: string; cursor: number | undefined; tie?: number; tieIds?: ReadonlySet<string> };
  let active: Paging[] = relays.map((url) => ({ url, cursor: opts.until }));
  // Below a seal the read address is read by the ids it names (CORD-03 §1).
  const gate = channel.readGate;
  const sealUntil = gate?.seal?.until;
  const walk = gate?.seal ? new SealWalk(gate.seal, opts.until === undefined ? Number.MAX_SAFE_INTEGER : opts.until * 1000 + 999) : undefined;
  const collected: NostrEvent[] = [];
  let count = 0;
  let failed = false;
  // A relay the EOSE grace cut off: its page went unread, so the run can't prove the bottom.
  let cut = false;
  let pages = 0;

  for (let page = 0; page < maxPages && active.length > 0; page++) {
    if (signal.aborted) break;
    if (page > 0 && opts.more && !opts.more(page)) break;
    pages++;
    const pageController = new AbortController();
    const pageSignal = AbortSignal.any([signal, pageController.signal]);
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const armGrace = () => {
      graceTimer ??= setTimeout(() => pageController.abort(), BACKFILL_EOSE_GRACE_MS);
    };

    const results = await Promise.all(
      active.map(async (relay) => {
        const pf = pageFilters(channel, {
          limit: BACKFILL_PAGE,
          cursor: relay.cursor,
          since: opts.since,
          freezeRetired: opts.freezeRetired,
          relay: relay.url,
        });
        const tie = relay.tie;
        const filters =
          tie !== undefined && !gate && (opts.since === undefined || tie >= opts.since)
            ? [...pf.filters, ...pf.filters.map((f) => ({ ...f, since: tie, until: tie, limit: BACKFILL_TIE_LIMIT }))]
            : pf.filters;
        if (filters.length === 0) return { relay, events: [] as NostrEvent[], ok: true, cut: false, pf };
        // Lost the race to a relay that answered first, which returns the same pages.
        const graced = () => pageController.signal.aborted && !signal.aborted;
        try {
          // Per-relay auth gate: each relay waits only for ITS OWN stream AUTHs.
          await opts.beforeRelay?.(relay.url, pageSignal);
          if (pageSignal.aborted) return { relay, events: [] as NostrEvent[], ok: false, cut: graced(), pf };
          const handle = nostr.relay(relay.url);
          const querySignal = AbortSignal.any([pageSignal, AbortSignal.timeout(8000)]);
          // A CLOSED page ("too many subscriptions", rate-limited) must fail, not
          // read as an empty one: that would seal the channel's history as exhausted.
          const events = handle.queryStrict
            ? await handle.queryStrict(filters, { signal: querySignal })
            : await handle.query(filters, { signal: querySignal });
          // Only a relay that HAS events starts the race clock; an instant empty EOSE must
          // not abort relays still mid-AUTH. Nor may a narrowed page: it lacks what the rest serve.
          if (events.length > 0 && !pf.narrowed) armGrace();
          return { relay, events, ok: true, cut: false, pf };
        } catch {
          return { relay, events: [] as NostrEvent[], ok: false, cut: graced(), pf };
        }
      }),
    );
    if (graceTimer !== undefined) clearTimeout(graceTimer);

    const next: Paging[] = [];
    const pageEvents: NostrEvent[] = [];
    // Once a relay's read reaches the seal, the next of its ids, newest first; the walk goes
    // on from its pages' own dates, whatever the ids came back as.
    let sealOn: number | undefined;
    if (walk && sealUntil !== undefined && !walk.done() && results.some((r) => r.ok && r.pf.sealed) && (opts.since === undefined || opts.since * 1000 < sealUntil)) {
      try {
        const step = await walk.step(nostr, relays, channel, BACKFILL_PAGE, signal, opts.known);
        // A page owed and not served leaves what lies past it unread, not absent.
        if (walk.broken) failed = true;
        // Held wraps not fetched again are history seen all the same (for `exhausted`).
        count += step.known;
        pageEvents.push(...step.wraps);
        for (const ev of step.wraps) {
          if (newest === undefined || ev.created_at > newest) newest = ev.created_at;
          if (oldest === undefined || ev.created_at < oldest) oldest = ev.created_at;
        }
        if (!walk.done() && step.bottomMs !== undefined) sealOn = Math.floor(step.bottomMs / 1000);
      } catch {
        failed = true;
      }
    }
    for (const { relay, events, ok, cut: graced, pf } of results) {
      if (!ok) {
        // A graced relay leaves the run, and coverage is the answering relays'. Any
        // other unread region blocks exhaustion and cursor advancement; retry later.
        if (graced) cut = true;
        else failed = true;
        continue;
      }
      const fresh = relay.tieIds ? events.filter((ev) => !relay.tieIds!.has(ev.id)) : events;
      pageEvents.push(...fresh);
      if (gate) {
        const cursor = gatedCursor(relay.cursor, events, pf, sealOn, opts.since);
        for (const ev of events) {
          if (newest === undefined || ev.created_at > newest) newest = ev.created_at;
          if ((relay.cursor === undefined || ev.created_at < relay.cursor) && (oldest === undefined || ev.created_at < oldest)) oldest = ev.created_at;
        }
        if (cursor !== undefined) next.push({ url: relay.url, cursor });
        continue;
      }
      // `paged`: the page's own answer, at or below the cursor (the tie read sits above it).
      // The first page's `until` is the caller's floor, re-read inclusively, so its own
      // second is no deeper; past that the cursor's second is new.
      let paged = 0;
      let pageLow = Infinity;
      let relayOldest = Infinity;
      for (const ev of events) {
        if (newest === undefined || ev.created_at > newest) newest = ev.created_at;
        if (relay.cursor !== undefined && ev.created_at > relay.cursor) continue;
        paged += 1;
        if (ev.created_at < pageLow) pageLow = ev.created_at;
        const deeper = relay.cursor === undefined || ev.created_at < relay.cursor || relay.tie !== undefined;
        if (deeper && ev.created_at < relayOldest) relayOldest = ev.created_at;
      }
      if (Number.isFinite(relayOldest)) {
        if (oldest === undefined || relayOldest < oldest) oldest = relayOldest;
      }
      // A full page pages on below its oldest second, which may have been cut short; the
      // cursor strictly falls, so a relay ignoring `until` (nothing at or below it) stops.
      if (paged >= BACKFILL_PAGE && pageLow > 0) {
        const tieIds = new Set<string>();
        for (const ev of events) if (ev.created_at === pageLow) tieIds.add(ev.id);
        next.push({ url: relay.url, cursor: pageLow - 1, tie: pageLow, tieIds });
      }
    }
    count += pageEvents.length;
    if (opts.onPage) {
      // Hand over each page as it lands; memory stays one page.
      if (pageEvents.length > 0) await opts.onPage(pageEvents);
    } else {
      collected.push(...pageEvents);
    }
    active = next;
    if (opts.onProgress && !failed && next.length > 0 && !signal.aborted) {
      await opts.onProgress(Math.max(...next.map((relay) => (relay.cursor ?? 0) + 1)));
    }
  }
  // `exhausted` = verifiably reached the bottom after seeing history. An all-empty
  // run is INCONCLUSIVE (pre-AUTH empty answers, stale cursor) and must not seal
  // the channel, so it's treated as a failure. Nor does a run with a relay cut off.
  const drained = active.length === 0 && !failed;
  const reachedBottom = drained && !cut;
  const exhausted = reachedBottom && count > 0;
  // The shallowest relay still paging bounds what EVERY relay has been read down to;
  // `oldest` is the deepest any one relay reached, which is no frontier at all.
  let coveredDownTo: number | undefined;
  if (!failed) {
    if (drained) coveredDownTo = oldest;
    else if (active.every((relay) => relay.cursor !== undefined)) {
      coveredDownTo = Math.max(...active.map((relay) => relay.cursor! + 1));
    }
  }
  return {
    oldest,
    newest,
    coveredDownTo,
    events: collected,
    count,
    pages,
    reachedBottom,
    exhausted,
    failed: failed || (reachedBottom && count === 0 && !opts.emptyOk),
  };
}

/**
 * Where a relay goes on from below a gated page (Vector `fetch_channel_history_paged`): the
 * shallowest frontier of each filter that came back full, and where its read address hands
 * on, below a stretch run dry or into the seal. Undefined once nothing is left to read.
 */
function gatedCursor(cursor: number | undefined, events: readonly NostrEvent[], pf: PageFilters, sealOn: number | undefined, since: number | undefined): number | undefined {
  const frontier = (evs: readonly NostrEvent[]) => {
    let low: number | undefined;
    for (const ev of evs) if ((cursor === undefined || ev.created_at < cursor) && (low === undefined || ev.created_at < low)) low = ev.created_at;
    return evs.length >= BACKFILL_PAGE && low !== undefined && low > 0 ? low - 1 : undefined;
  };
  const read = pf.read;
  const readEvs = read ? events.filter((e) => read.authors.has(e.pubkey)) : [];
  const otherEvs = read ? events.filter((e) => !read.authors.has(e.pubkey)) : events;
  const candidates: number[] = [];
  const other = frontier(otherEvs);
  if (other !== undefined) candidates.push(other);
  if (read) {
    const full = frontier(readEvs);
    if (full !== undefined) candidates.push(full);
    else if (readEvs.length < BACKFILL_PAGE && read.floor > 0 && (since === undefined || since <= read.floor - 1)) candidates.push(read.floor - 1);
  }
  if (pf.sealed && sealOn !== undefined) candidates.push(sealOn);
  if (candidates.length === 0) return undefined;
  const nextCursor = Math.max(...candidates);
  if (cursor === undefined || nextCursor < cursor) return nextCursor;
  // The walk moves through a page's ids while its date holds: it keeps its own place.
  return pf.sealed && nextCursor === sealOn ? cursor : undefined;
}

export interface BackfillResult {
  /** Deepest `created_at` any relay returned. */
  oldest?: number;
  newest?: number;
  /** Pages asked for, the budget a caller shares between passes. */
  pages: number;
  /** Every relay ran out of history (down to `since`, when given) and none failed. */
  reachedBottom: boolean;
  /**
   * Down to which `created_at` every relay has been read — the only value that
   * may become a cursor. Absent once any relay failed.
   */
  coveredDownTo?: number;
  events: NostrEvent[];
  count: number;
  exhausted: boolean;
  failed: boolean;
}

/** Floor between two bus rings from one round's older-history pages. */
const OLDER_RING_MS = 1_500;
/** The same floor for every page of a background round, none of which is on screen. */
const BACKGROUND_RING_MS = 5_000;
/**
 * Floor between two community-wide `c2:` rings owed by background rounds, across
 * every channel: each re-runs the mention and per-channel scans over the whole
 * tenant, for pages of history that rarely change what they show.
 */
const BACKGROUND_WIDE_RING_MS = 60_000;

interface ThrottledRing {
  /** Rings now if the floor has passed, else once it does. */
  ring(): void;
  /** Ring now if a write is still unannounced. */
  flush(): void;
}

/** Call `emit` at most once per `floorMs`, never dropping the last write. */
function throttledRing(emit: () => void, floorMs: number): ThrottledRing {
  let last = 0;
  let owed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!owed) return;
    owed = false;
    last = Date.now();
    emit();
  };
  return {
    ring() {
      owed = true;
      const wait = last + floorMs - Date.now();
      if (wait <= 0) fire();
      else timer ??= setTimeout(fire, wait);
    },
    flush: fire,
  };
}

/** Channels whose background writes still owe the community-wide `c2:` ring. */
const wideOwed = new Set<string>();
const wideRing = throttledRing(() => {
  const ids = [...wideOwed];
  wideOwed.clear();
  emitWireScopes(ids.map((id) => `c2:${id}`));
}, BACKGROUND_WIDE_RING_MS);

/**
 * A background round's pages: `c2old:` at once for the channel's own open
 * timeline, `c2:` for everything community-wide on the slower shared floor.
 */
function backgroundRing(idHex: string): ThrottledRing {
  return throttledRing(() => {
    emitWireScopes([`c2old:${idHex}`]);
    wideOwed.add(idHex);
    wideRing.ring();
  }, BACKGROUND_RING_MS);
}

/**
 * Channels whose last round fetched wraps but decrypted none (a stranded invite,
 * an un-adopted rekey), so the timeline doesn't present "No messages yet" as a
 * verdict. In-memory; cleared once any round decrypts something.
 */
const decodeDeadEnds = new Set<string>();

/** Whether the channel's last sync round returned wraps none of which opened. */
export function channelDecodeDeadEnd(channelIdHex: string): boolean {
  return decodeDeadEnds.has(channelIdHex);
}

/** What a round needs beyond the topic string. Registered by the live view. */
export interface ChannelSyncContext {
  nostr: NostrLike;
  community: Community;
  channel: Channel;
}

const contexts = new Map<string, ChannelSyncContext>();

/**
 * Register the live context for `c2:<channelIdHex>` rounds. Returns a release;
 * an older mount's teardown never clobbers a newer registration.
 */
export function setChannelSyncContext(channelIdHex: string, ctx: ChannelSyncContext): () => void {
  contexts.set(channelIdHex, ctx);
  return () => {
    if (contexts.get(channelIdHex) === ctx) contexts.delete(channelIdHex);
  };
}

/** How many pages a round may spend on each pass below the newest page. */
export interface RoundBudget {
  bridgePages: number;
  olderPages: number;
  /**
   * An empty older answer below held history seals the channel. Without it a
   * walk whose last page ended exactly at the bottom could never finish, since
   * an all-empty run is otherwise inconclusive.
   */
  sealOnEmpty?: boolean;
  /**
   * Background: no sync task (the in-chat indicator means "this conversation is
   * catching up", and every task change re-renders its readers) and every write
   * announced through one throttled ring, since each `c2:` ring re-runs the
   * community-wide readers.
   */
  background?: boolean;
}

/** The open channel's round: a burst is bridged now, deep history is left to scrolling and the walker. */
const LIVE_ROUND: RoundBudget = { bridgePages: BACKFILL_MAX_PAGES, olderPages: ROUND_OLDER_PAGES };

export interface RoundOutcome {
  /** History remains unread below `oldest` or inside an unfinished bridge. */
  more: boolean;
  /** The round moved the channel's cursor. */
  progressed: boolean;
  /** A relay or a store write failed somewhere in the round. */
  failed: boolean;
  /**
   * More of what was fetched failed to open than opened. Wrap signatures are
   * unchecked, so a relay can mint these endlessly to keep a walk "progressing".
   */
  mostlyUnopened: boolean;
}

/** Channels whose store was checked against their cursor this session. */
const storeChecked = new Set<string>();

/** Tests only: a cursor seeded without rows in the store is taken at its word. */
export function _trustCursorForTests(idHex: string): void {
  storeChecked.add(idHex);
}

/**
 * A channel's stream addresses and the window each is read for, order-free: what its
 * cursor was read over. A cut lifted (a Private Channel made public again un-retires
 * its root stream) reads the address anew, since a retired one leaves the REQs once
 * history reached bottom and the cursor moved on without it.
 */
export function streamSetSig(channel: Channel): string {
  const reads = [...new Set(channel.streams.map((s) => `${s.group.pk}@${s.retiredAt ?? ""}`))].sort();
  return bytesToHex(sha256(new TextEncoder().encode(`v2|${reads.join(",")}`)));
}

const ABORTED: RoundOutcome = { more: true, progressed: false, failed: false, mostlyUnopened: false };

/**
 * One catch-up round: the newest page first (painted immediately), then the
 * BRIDGE between the saved cursor's `newest` and that page (else an offline burst
 * leaves a permanent hole), then bounded older paging from the saved `oldest`.
 */
export async function syncChannelRound(
  ctx: ChannelSyncContext,
  signal: AbortSignal,
  budget: RoundBudget = LIVE_ROUND,
): Promise<RoundOutcome> {
  const { nostr, community, channel } = ctx;
  const idHex = channel.idHex;
  // Scoped `c2:<id>` so the chat view can tell its own catch-up from other sync.
  const task = budget.background ? undefined : beginSyncTask(`#${channel.name}`, { scope: `c2:${idHex}` });
  const pageRing = budget.background ? backgroundRing(idHex) : undefined;
  if (!budget.background) perfMark("chan.round start", `#${channel.name}`);
  try {
    // Heal a POISONED cursor: `exhausted` with `oldest === 0` was sealed by an
    // all-empty run and never paged; clear it so history gets pulled.
    if (!budget.background) prioritizeStreamCursor(idHex);
    let saved = await readStreamCursor(idHex);
    if (saved?.exhausted && !saved.oldest) {
      saved = { ...saved, exhausted: false };
      void clearStreamExhausted(idHex);
    }
    // What the cursor read is only true of the addresses it read and the rows the
    // store still holds. A changed address set (a writer window, a rekey, a cursor from
    // before the field) or a store with none of the channel's rows starts the read
    // over, the second also past the seen-wrap memo, which vouches for rows that are gone.
    const streams = streamSetSig(channel);
    let ignoreSeen = false;
    if (saved && saved.streams !== streams) {
      saved = undefined;
      await resetStreamCursor(idHex, streams);
    } else if (saved && !storeChecked.has(idHex)) {
      storeChecked.add(idHex);
      const rows = await queryChannelRumors(community.idHex, idHex, { limit: 1, signal }).catch(() => undefined);
      if (rows?.length === 0) {
        saved = undefined;
        ignoreSeen = true;
        await resetStreamCursor(idHex, streams);
      }
    }
    // Not awaited: later patches queue behind it (`withCursorLock`), and nothing here reads it back.
    if (!saved) void updateStreamCursor(idHex, { streams }).catch(() => undefined);
    if (signal.aborted) return ABORTED;
    // Sealed wraps already stored aren't fetched again; a store that lost the channel's rows reads past the memo.
    const known = ignoreSeen ? undefined : await processedPlaneWraps();

    // Retired-epoch freeze: once history reached bottom, retired stream addresses
    // leave every REQ (an ejected keyholder can sign wraps there forever). A rekey
    // adoption clears `exhausted`, so each newly retired epoch gets one final sweep.
    const freezeRetired = Boolean(saved?.exhausted);

    // Hold each relay's pages until THAT relay ACKs our stream AUTHs: a kind-1059
    // REQ racing NIP-42 gets CLOSED and reads as empty.
    const authGate = (url: string, pageSignal: AbortSignal) => whenAuthSettled(url, () => channel.streams.map((s) => s.group), pageSignal);
    let synced = 0;
    const tick = () => {
      if (synced > 0) task?.update({
          detail: t(
            { id: "channelSync.messageCount", defaultMessage: "{count, plural, one {# message} other {# messages}}" },
            { count: synced },
          ),
        });
    };
    // Decrypt + commit per page (each write rings the bus). A page that failed to
    // commit must never be covered by a saved cursor.
    let writeFailed = false;
    // Wraps fetched that failed to open: a round of nothing else is no reason to requeue.
    let unopened = 0;
    // Wraps actually tried: those the memo skipped are stored already, not undecryptable.
    let tried = 0;
    // Message rows the last tracked page opened that the store didn't hold yet.
    let pageNewRows = 0;
    /**
     * Writes a page and returns the newest `created_at` among its wraps that are
     * KNOWN good — opened now or earlier. Wrap signatures are never checked, so an
     * unopened one's timestamp is relay-supplied and must not become a cursor.
     * `track` counts the page's new rows into `pageNewRows`, asking the store rather
     * than the seen-wrap memo (schema migration 6 emptied it).
     */
    const writePage = async (events: NostrEvent[], ring?: ThrottledRing, track = false): Promise<number | undefined> => {
      if (track) pageNewRows = 0;
      if (signal.aborted) return undefined;
      // Skip wraps whose rumors are already stored (the wire's persisted memo).
      const fresh = ignoreSeen ? events : await unseenPlaneWraps(events);
      if (signal.aborted) return undefined;
      const freshIds = new Set(fresh.map((w) => w.id));
      let top: number | undefined;
      const consider = (createdAt: number) => {
        if (createdAt <= nowSecs() + MAX_CURSOR_AHEAD_SECS && (top === undefined || createdAt > top)) {
          top = createdAt;
        }
      };
      for (const ev of events) if (!freshIds.has(ev.id)) consider(ev.created_at);
      if (fresh.length === 0) return top;
      tried += fresh.length;
      const opened = await openChatBatch(fresh, channel, { signal, remember: !budget.background });
      // Logout's purge aborts the round: nothing decrypted may land after it.
      if (signal.aborted) return undefined;
      unopened += fresh.length - opened.length;
      if (opened.length === 0) return top;
      const openedIds = new Set(opened.flatMap((o) => o.wrapId ?? []));
      for (const ev of fresh) if (openedIds.has(ev.id)) consider(ev.created_at);
      if (track) {
        const rows = opened.filter((o) => CHAT_ROW_KINDS.includes(o.kind));
        const held = await queryChannelRumorsByIds(community.idHex, idHex, rows.map((o) => o.rumorId), { signal })
          .catch(() => []);
        if (signal.aborted) return undefined;
        pageNewRows = rows.length - held.length;
      }
      const stored = await writeRumors(community.idHex, opened, { ring: !ring, holdSeals: !budget.background });
      if (stored) {
        ring?.ring();
        // Only wraps that OPENED: a failed one may be readable with a later key.
        noteChatWrapsSeen(opened.flatMap((o) => o.wrapId ?? []));
      } else writeFailed = true;
      synced += opened.length;
      tick();
      return top;
    };

    // Pass 1: the newest page, committed first — it's what the viewer sees. Past a
    // complete round only what's newer is asked for; the bridge fills a burst.
    // Anchored on the later of the newest wrap and when the last complete read began.
    const roundStart = nowSecs();
    const newestSince = saved?.newest
      ? Math.max(0, Math.max(saved.newest, Math.min(saved.readAt ?? 0, roundStart)) - NEWEST_OVERLAP_SECS)
      : undefined;
    let top1: number | undefined;
    const newest = await backfillStore(nostr, community.relays, channel, signal, {
      maxPages: 1,
      since: newestSince,
      emptyOk: newestSince !== undefined,
      freezeRetired,
      known,
      beforeRelay: authGate,
      onPage: async (events) => {
        if (!budget.background) perfMark("chan.newest page", `${events.length} wrap(s)`);
        const top = await writePage(events, pageRing);
        if (!budget.background) perfMark("chan.newest committed", `${synced} opened`);
        if (top !== undefined && (top1 === undefined || top > top1)) top1 = top;
      },
    });
    if (signal.aborted) return ABORTED;

    // Pass 2 (the bridge): the region between the saved `newest` and pass 1. A gap
    // too big for the budget is recorded as `bridge` and resumed below its read
    // span next round, so every round makes progress into it.
    const since0 = saved?.newest || undefined;
    let bridgeFailed = false;
    let complete = false;
    let bridgeRecord: StreamBridge | undefined;
    if (!newest.failed) {
      if (since0 === undefined || newest.reachedBottom || newest.coveredDownTo === undefined || top1 === undefined) {
        // First round (pass 1 is the top), or pass 1 itself reached below `newest`.
        complete = since0 === undefined || newest.reachedBottom;
      } else {
        const gap = saved?.bridge && saved.bridge.until > since0 ? saved.bridge : undefined;
        let pages = budget.bridgePages;
        const segment = async (until: number, since: number) => {
          const r = await backfillStore(nostr, community.relays, channel, signal, {
            until,
            since,
            maxPages: pages,
            emptyOk: true,
            freezeRetired,
            known,
            beforeRelay: authGate,
            onPage: async (events) => {
              await writePage(events, pageRing);
            },
          });
          pages -= r.pages;
          if (r.failed) bridgeFailed = true;
          return r;
        };
        // Segment A: below pass 1, down to the recorded gap's read span (or `newest`).
        const aFloor = gap ? gap.top : since0;
        let aDone = newest.coveredDownTo <= aFloor;
        if (!aDone && pages > 0) {
          const a = await segment(newest.coveredDownTo - 1, aFloor);
          if (a.reachedBottom) aDone = true;
          else if (!a.failed && a.coveredDownTo !== undefined) bridgeRecord = { top: top1, until: a.coveredDownTo };
        }
        if (aDone) {
          if (!gap) complete = true;
          else {
            // Segment B: the gap's unread remainder, down to `newest`.
            bridgeRecord = { top: top1, until: gap.until };
            if (pages > 0) {
              const b = await segment(gap.until - 1, since0);
              if (b.reachedBottom) {
                complete = true;
                bridgeRecord = undefined;
              } else if (!b.failed && b.coveredDownTo !== undefined) {
                bridgeRecord = { top: top1, until: b.coveredDownTo };
              }
            }
          }
        }
      }
    }
    if (signal.aborted) return ABORTED;

    // Pass 3: older history, from the saved cursor or just below pass 1. `oldest` is
    // saved page by page (`onProgress`), since leaving the channel aborts the round.
    // Rings are throttled to OLDER_RING_MS: these pages are off-screen and every
    // ring re-runs community-wide readers.
    const resumeFrom = saved?.oldest || (newest.coveredDownTo !== undefined ? newest.coveredDownTo - 1 : undefined);
    const olderRing = pageRing ?? throttledRing(() => emitWireScopes([`c2:${idHex}`]), OLDER_RING_MS);
    const sealOnEmpty = Boolean(budget.sealOnEmpty && saved?.oldest);
    let older: BackfillResult = { events: [], count: 0, pages: 0, reachedBottom: true, exhausted: true, failed: false };
    try {
      // Nothing older once the bottom was reached; otherwise the budget's pages.
      if (!saved?.exhausted && budget.olderPages > 0) {
        // Rows stored below the frontier were read before a restart, and the timeline
        // shows them right under the rows above it: past the budget, page on while pages
        // bring rows the store lacks, so the stretch between isn't left for the history
        // walk. Cold channels have none.
        const reconnect = resumeFrom !== undefined &&
          (await queryChannelRumors(community.idHex, idHex, { limit: 1, before: resumeFrom + 1, signal }).catch(() => [])).length > 0;
        if (signal.aborted) return ABORTED;
        older = await backfillStore(nostr, historyRelays(community), channel, signal, {
          until: resumeFrom,
          maxPages: reconnect ? Math.max(budget.olderPages, BACKFILL_MAX_PAGES) : budget.olderPages,
          emptyOk: sealOnEmpty,
          freezeRetired,
          known,
          beforeRelay: authGate,
          more: reconnect ? (read) => read < budget.olderPages || pageNewRows > 0 : undefined,
          onPage: async (events) => {
            await writePage(events, olderRing, reconnect);
          },
          onProgress: async (coveredDownTo) => {
            if (!writeFailed) await updateStreamCursor(idHex, { oldest: coveredDownTo });
          },
        });
      }
    } finally {
      olderRing.flush();
    }
    if (signal.aborted) return ABORTED;

    // The cursor merge is monotonic. `newest` advances ONLY when the newest region
    // is verifiably complete, and nothing advances past a page that failed to commit.
    if (!writeFailed) {
      await updateStreamCursor(idHex, {
        newest: complete && top1 !== undefined && top1 > 0 ? top1 : undefined,
        readAt: complete && !newest.failed && !bridgeFailed ? roundStart : undefined,
        bridge: complete ? null : bridgeRecord,
        oldest: older.coveredDownTo,
        exhausted: older.exhausted || (sealOnEmpty && older.reachedBottom) ? true : undefined,
      });
    }

    // A round that pulled wraps and opened none marks a decode dead end; any opened
    // rumor clears it.
    if (synced > 0) decodeDeadEnds.delete(idHex);
    else if (tried > 0) decodeDeadEnds.add(idHex);

    // Ring once the cursor lands, even with nothing decrypted, so a stale scroll-up
    // affordance updates. On `c2cur:`, not `c2:`: only the timeline reads the
    // cursor, and `c2:` would re-run every community-wide reader.
    emitWireScopes([`c2cur:${idHex}`]);

    // Total failure with nothing decrypted: throw so the scheduler retries rather
    // than stamping a likely-wedged topic fresh.
    if (synced === 0 && newest.failed && older.failed) {
      throw new Error("channel backfill reached no relay");
    }

    const after = await readStreamCursor(idHex);
    return {
      more: !after?.exhausted || after.bridge !== undefined,
      progressed: JSON.stringify(after ?? null) !== JSON.stringify(saved ?? null),
      failed: newest.failed || older.failed || bridgeFailed || writeFailed,
      mostlyUnopened: unopened > synced,
    };
  } finally {
    pageRing?.flush();
    task?.end();
  }
}

registerSyncTopic("c2:", {
  minIntervalMs: CHANNEL_SYNC_MIN_INTERVAL_MS,
  staleAfterMs: CHANNEL_SYNC_STALE_AFTER_MS,
  handler: async ({ topic, signal }) => {
    const ctx = contexts.get(topic.slice("c2:".length));
    // A missing context is an ordering bug (it's registered before the want).
    if (!ctx) throw new Error(`no channel sync context for ${topic}`);
    await syncChannelRound(ctx, signal);
  },
});

/**
 * A background history round's budget. Bounded so one deep channel can't hold
 * the scheduler's single background lane; the topic re-queues itself instead.
 */
// Short rounds, so the topic's duty cycle rests in short gaps rather than
// after minutes of solid paging.
const HISTORY_ROUND: RoundBudget = { bridgePages: 10, olderPages: 4, sealOnEmpty: true, background: true };

const historyContexts = new Map<string, ChannelSyncContext>();

/** Drop every registered context: each holds a channel's stream secrets. Logout's purge. */
export function clearChannelSyncContexts(): void {
  contexts.clear();
  historyContexts.clear();
}

/**
 * Register the context for `c2hist:<channelIdHex>`, the background walk that
 * reads every channel's history down to the bottom whether or not it is ever
 * opened, so local search covers it. Same release rule as the live context.
 */
export function setChannelHistoryContext(channelIdHex: string, ctx: ChannelSyncContext): () => void {
  historyContexts.set(channelIdHex, ctx);
  return () => {
    if (historyContexts.get(channelIdHex) === ctx) historyContexts.delete(channelIdHex);
  };
}

registerSyncTopic("c2hist:", {
  minIntervalMs: 5_000,
  // Search coverage, not anything on screen: megabytes per round are left for Wi-Fi.
  unmeteredOnly: true,
  // Every channel is its own topic, so without this the walk runs round after
  // round across them, pinning a core until all history is on disk.
  dutyCycle: 0.2,
  // A walked channel is revisited now and then for gaps the wire's lookback skipped.
  staleAfterMs: 3 * 60 * 60_000,
  // The community on screen is walked before the rest: its newest pages are what its reader waits for.
  rank: (topic) => {
    const idHex = topic.slice("c2hist:".length);
    const active = activeScopeId("c2:");
    const ctx = contexts.get(idHex) ?? historyContexts.get(idHex);
    return active !== undefined && ctx?.community.idHex === active ? 1 : 0;
  },
  handler: async ({ topic, signal }) => {
    const idHex = topic.slice("c2hist:".length);
    const ctx = contexts.get(idHex) ?? historyContexts.get(idHex);
    if (!ctx) throw new Error(`no channel history context for ${topic}`);
    let outcome: RoundOutcome;
    try {
      outcome = await syncChannelRound(ctx, signal, HISTORY_ROUND);
    } catch {
      // Unreachable, or an empty channel (an all-empty answer is inconclusive):
      // either way the walk waits for the next stale pass rather than spinning.
      return;
    }
    // Ask again right away while each round still gets somewhere; one that mostly
    // fetched what wouldn't open waits for the stale pass instead.
    if (!signal.aborted && outcome.more && outcome.progressed && !outcome.mostlyUnopened) invalidateSyncTopic(topic);
  },
});
