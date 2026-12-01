/**
 * Collect Private Channel keys owed to this member on the Channels' access planes
 * (CORD-03 §5), on the vsk-13 Roster: a Role, overwrite or sync lets a member in,
 * and any key holder delivers the key. Only Channels the fold says this member is
 * entitled to and holds no key for are watched; later rotations are the rekey
 * watcher's.
 */

import { noteRefused, refusedBefore } from "@/concord/lib/blobOnce";
import type { NostrEvent, NostrFilter, NPool } from "@nostrify/nostrify";
import { useNostr } from "@nostrify/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { useCommunityEntry, useUpdateCommunityList } from "@/concord/hooks/useCommunityList";
import { useControlFold } from "@/concord/hooks/useControlPlane";
import { accessDeliveryAdmits, accessKeyRefuted, accessPlane, parseDelivery } from "@/concord/lib/delivery";
import { bytesToHex, hex32, type GroupKey } from "@/concord/lib/derive";
import { KIND_WRAP } from "@/concord/lib/kinds";
import { base64ToBytes, decodeWrappedKey, myLocator } from "@/concord/lib/rekey";
import { isEntitled, readsHistory } from "@/concord/lib/channelAccess";
import { channelPermissions, Permissions } from "@/concord/lib/roles";
import type { FoldedControl } from "@/concord/lib/control";
import { adoptHistoryDeliveries, heldHistoryViews, historyViewsGeneration, historyViewsReady, parseHistoryDelivery, subscribeHistoryViews } from "@/concord/lib/history";
import { sweepControl, whenAuthSettled } from "@/concord/lib/planeSync";
import { registerStreamKeys } from "@/concord/lib/streamAuth";
import { peekPendingWraps } from "@/concord/lib/rumorStore";
import { openWrap, openWrapsBatched, type OpenedEvent, type OpenedWireEvent } from "@/concord/lib/stream";
import { idIsHash, verifyEventsOnce } from "@/lib/verifyCache";
import { ecDecryptBatch, ecVerifyBatch } from "@/lib/verifyPool";
import type { Community } from "@/concord/lib/types";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { nowSecs } from "@/lib/relayClock";
import { logSync } from "@/lib/syncLog";
import { majorityOf, quorum, rereadOnBackoff } from "@/concord/lib/quorum";
import { useWireScopes } from "@/wire/useWireScopes";
import { setWatched } from "@/wire/watched";
import { authoritySig } from "@/concord/lib/accessDuty";
import { useCoalescedRefetch } from "@/concord/hooks/useCoalescedRefetch";
import { useNewlyOwed, useOwedReread } from "@/concord/hooks/useOwedReread";

/** The least time between two Control Plane reads a stray delivery asks for. */
const FRESHEN_GAP_MS = 3_000;

/** Pages of one access plane read per relay, and their size (Vector `plane_wraps_paged`: 6×200). */
const ACCESS_PAGES = 6;
const ACCESS_PAGE = 200;
/** Limit for the one wide ask that drains a same-second wall (as the plane sweeps' `wallPage`). */
const ACCESS_WALL = 10_000;
/**
 * A page fails after this long with nothing arriving (Tor, a busy phone: the page's
 * EOSE queues behind every event the socket delivered before it). Silence, not total
 * time: a plane's deliveries run ~55 KB a wrap, and on a phone every relay's pages
 * share one radio, so a page still arriving can take minutes.
 */
const PLANE_PAGE_TIMEOUT_MS = 25_000;
/** What a page may take in all, still arriving: only a relay trickling forever reaches it. */
const PLANE_PAGE_CEILING_MS = 5 * 60_000;
/** How long a read waits for a majority once one relay has answered: past a page's timeout. */
export const ACCESS_QUORUM_GRACE_MS = PLANE_PAGE_TIMEOUT_MS + 5_000;

/**
 * A relay's plane wraps already read this session. Planes are re-read on a minute's
 * timer by several hooks and a wrap never changes, so a plane read whole in the last
 * {@link ACCESS_FULL_READ_MS} is read again only from {@link ACCESS_OVERLAP_SECS}
 * before the last read began (publisher clock skew; CORD-01 forbids backdating).
 */
const ACCESS_FULL_READ_MS = 6 * 60 * 60_000;
const ACCESS_OVERLAP_SECS = 3600;
const planeReads = new Map<string, { fullAt: number; readAt: number; wraps: Map<string, HeldWrap> }>();

/**
 * A held wrap whose opening is memoized ({@link openedPlaneWraps}): all a re-read
 * needs of it. Holding the wrap itself cost its whole ciphertext (~28 KB a delivery
 * on a busy community) for every relay that served it.
 */
interface SlimWrap {
  id: string;
  pubkey: string;
  slim: true;
}
type HeldWrap = NostrEvent | SlimWrap;
const isSlim = (wrap: HeldWrap): wrap is SlimWrap => "slim" in wrap;

/** The memoized opening of a slimmed wrap; `undefined` once the memo has dropped it. */
function slimOpening(wrap: SlimWrap): OpenedEvent | null | undefined {
  const hit = openedPlaneWraps.get(wrap.id);
  return hit && hit.pk === wrap.pubkey ? hit.opened : undefined;
}

/** Replace every held wrap whose opening is now memoized with its {@link SlimWrap}. */
function slimPlaneReads(): void {
  for (const read of planeReads.values()) {
    for (const [id, wrap] of read.wraps) {
      if (isSlim(wrap)) continue;
      const hit = openedPlaneWraps.get(id);
      if (hit && hit.pk === wrap.pubkey) read.wraps.set(id, { id, pubkey: wrap.pubkey, slim: true });
    }
  }
}
/**
 * Whole wraps {@link planeReads} holds across every plane (ciphertext, up to ~28 KB
 * each); only a copy whose opening isn't memoized stays whole.
 */
export const PLANE_READS_MAX_WRAPS = 4096;
/**
 * Entries held in all, slim ones included (~150 B each). A plane dropped here is read
 * WHOLE again, every page off every relay, on each hook's next refetch: a cap a busy
 * community passes turns every minute's re-read into a full download.
 */
export const PLANE_READS_MAX_HELD = 131_072;

function wholeIn(read: { wraps: Map<string, HeldWrap> }): number {
  let whole = 0;
  for (const wrap of read.wraps.values()) if (!isSlim(wrap)) whole++;
  return whole;
}

/**
 * Drop expired plane reads (a retired epoch's plane is never asked for again), then the
 * oldest past either budget. Run after a read's wraps are slimmed, never between: fresh
 * wraps are whole until opened, and would count a big community's planes out at once.
 */
function prunePlaneReads(now: number, keep: ReadonlySet<string>): void {
  let held = 0;
  let whole = 0;
  for (const [key, read] of planeReads) {
    if (!keep.has(key) && now - read.fullAt >= ACCESS_FULL_READ_MS) planeReads.delete(key);
    else {
      held += read.wraps.size;
      whole += wholeIn(read);
    }
  }
  // Insertion order is read order: a read re-inserts its key last. The planes just read
  // are spared the count cap; whole wraps (a flood of copies no memo covers) are memory,
  // and spare only the last plane read.
  const last = [...planeReads.keys()].at(-1);
  for (const [key, read] of planeReads) {
    if (held <= PLANE_READS_MAX_HELD && whole <= PLANE_READS_MAX_WRAPS) break;
    if (key === last || (keep.has(key) && whole <= PLANE_READS_MAX_WRAPS)) continue;
    planeReads.delete(key);
    held -= read.wraps.size;
    whole -= wholeIn(read);
  }
}

/** Planes {@link planeReads} holds and their wraps, for tests. */
export function planeReadsHeld(): { planes: number; wraps: number; whole: number } {
  let wraps = 0;
  let whole = 0;
  for (const read of planeReads.values()) {
    wraps += read.wraps.size;
    for (const wrap of read.wraps.values()) if (!isSlim(wrap)) whole++;
  }
  return { planes: planeReads.size, wraps, whole };
}

/**
 * Each wrap's opening by id, so a re-read reopens only what's new; `null` for one that
 * doesn't open. By id, not object: every relay serves its own copy and a full re-read
 * fresh ones, and whichever copy came first decided what was reopened: a whole flooded
 * plane (thousands, ~1 s on a phone) per community open. Only a copy whose id is its
 * hash is memoized or served from here. Held without the seal, which no reader of a
 * plane uses and which is most of an opening. Holds plaintext: cleared on logout.
 */
const openedPlaneWraps = new Map<string, { pk: string; opened: OpenedEvent | null }>();
const OPENED_PLANE_WRAPS_MAX = 32_768;
/** Openings under way, by wrap id: a copy arriving meanwhile waits for it. Settled ones are deleted. */
const openingPlaneWraps = new Map<string, { pk: string; opened: Promise<OpenedEvent | null> }>();

function withoutSeal(opened: OpenedWireEvent | undefined): OpenedEvent | null {
  if (!opened) return null;
  const { seal: _seal, ...rest } = opened;
  return rest;
}

function memoizedOpening(wrap: NostrEvent): OpenedEvent | null | undefined {
  const hit = openedPlaneWraps.get(wrap.id);
  return hit && hit.pk === wrap.pubkey && idIsHash(wrap) ? hit.opened : undefined;
}
/**
 * Open plane wraps, memoizing each whose id is its hash; `null` for one that doesn't
 * open. One already memoized (opened by an earlier page or read) is answered from the memo.
 */
async function openPlaneWraps(items: ReadonlyArray<{ wrap: NostrEvent; at: { plane: GroupKey } }>): Promise<Array<OpenedEvent | null>> {
  const out: Array<OpenedEvent | null | undefined> = items.map(({ wrap }) => memoizedOpening(wrap));
  // Every relay hands over its copy of a page at once, and the read's last pass follows
  // before those are memoized: a wrap already being opened is waited for, not reopened.
  const joined: Array<Promise<void>> = [];
  const todo: Array<{ item: (typeof items)[number]; i: number }> = [];
  /** A repeat within this batch: slot `i` takes what `todo[j]` opens. */
  const repeats: Array<{ i: number; j: number }> = [];
  const firstAt = new Map<string, number>();
  items.forEach((item, i) => {
    if (out[i] !== undefined) return;
    const { wrap } = item;
    const pending = openingPlaneWraps.get(wrap.id);
    const j = firstAt.get(wrap.id);
    if (pending && pending.pk === wrap.pubkey && idIsHash(wrap)) joined.push(pending.opened.then((o) => void (out[i] = o)));
    else if (j !== undefined && idIsHash(wrap) && idIsHash(todo[j].item.wrap)) repeats.push({ i, j });
    else {
      firstAt.set(wrap.id, todo.length);
      todo.push({ item, i });
    }
  });
  if (todo.length > 0) {
    const run = openWrapsBatched(todo.map(({ item }) => ({ wrap: item.wrap, stream: item.at.plane })), (seals) => verifyEventsOnce(seals, ecVerifyBatch), OPEN_SLICE_MS, ecDecryptBatch);
    for (const [j, { item: { wrap } }] of todo.entries()) {
      // Only a copy whose id is its hash may stand in for another (as for the memo).
      if (!idIsHash(wrap)) continue;
      const entry = { pk: wrap.pubkey, opened: run.then((all) => withoutSeal(all[j]), () => null) };
      openingPlaneWraps.set(wrap.id, entry);
      void entry.opened.finally(() => {
        if (openingPlaneWraps.get(wrap.id) === entry) openingPlaneWraps.delete(wrap.id);
      });
    }
    const opened = await run;
    todo.forEach(({ item: { wrap }, i }, j) => {
      const o = withoutSeal(opened[j]);
      out[i] = o;
      if (!idIsHash(wrap)) return;
      if (openedPlaneWraps.size >= OPENED_PLANE_WRAPS_MAX) openedPlaneWraps.delete(openedPlaneWraps.keys().next().value!);
      openedPlaneWraps.set(wrap.id, { pk: wrap.pubkey, opened: o });
    });
    for (const { i, j } of repeats) out[i] = out[todo[j].i];
  }
  await Promise.all(joined);
  return out.map((o) => o ?? null);
}

/** Max unbroken decrypt time before yielding (as `openPlaneWrapsChunked`). */
const OPEN_SLICE_MS = 5;

/** Forget the access-plane wraps read this session. Logout. */
export function clearAccessPlaneMemory(): void {
  planeReads.clear();
  openedPlaneWraps.clear();
  openingPlaneWraps.clear();
  planeReadsInFlight.clear();
}

/**
 * One page off one relay that THROWS on a CLOSED (auth-required, rate-limited) or a
 * timeout, where `query` would answer an empty page.
 */
export function queryRelayStrict(nostr: NPool, url: string, filter: NostrFilter, signal: AbortSignal): Promise<NostrEvent[]> {
  const relay = nostr.relay(url) as ReturnType<NPool["relay"]> & {
    queryStrict?: (filters: NostrFilter[], opts?: { signal?: AbortSignal; idleMs?: number }) => Promise<NostrEvent[]>;
  };
  if (!relay.queryStrict) return relay.query([filter], { signal: AbortSignal.any([signal, AbortSignal.timeout(PLANE_PAGE_TIMEOUT_MS)]) });
  return relay.queryStrict([filter], { signal: AbortSignal.any([signal, AbortSignal.timeout(PLANE_PAGE_CEILING_MS)]), idleMs: PLANE_PAGE_TIMEOUT_MS });
}

/** Plane reads in flight, by `url|pk`: every hook re-reading a plane shares one. */
const planeReadsInFlight = new Map<string, Promise<HeldWrap[]>>();
/** Who wants each page of an in-flight plane read as it arrives, by `url|pk`. */
const planePageListeners = new Map<string, Set<(wraps: NostrEvent[]) => void>>();
/** Planes read at once off one relay. */
const PLANES_AT_ONCE = 4;

/**
 * A member's collection (`wanted`) pages a plane in growing pages and stops once nothing
 * on it is owed: its key is the plane's newest delivery (a minting delivery to ~600
 * members is 13 parts), and a ~55 KB wrap shares the radio with every relay's. As deep
 * in all as a whole read.
 */
const PARTIAL_PAGE_SIZES = [16, 50];
const partialPageSize = (depth: number) => PARTIAL_PAGE_SIZES[depth] ?? ACCESS_PAGE;
const PARTIAL_DEPTH = ACCESS_PAGES * ACCESS_PAGE;
/**
 * Pages a member's collection asks for at once across every relay, shallowest first and
 * then by relay: every relay's first page comes before anyone's second, so one relay
 * missing a delivery (or slow, or flooded) costs a round, while a page a relay answered
 * lets the rest skip that plane.
 */
const PARTIAL_PAGES_AT_ONCE = 6;
/** Pages waiting for a slot; only asks in flight, each removed as it starts. */
const partialWaiting: Array<{ depth: number; rank: number; seq: number; start: () => void }> = [];
let partialRunning = 0;
let partialSeq = 0;

async function partialSlot(depth: number, rank: number): Promise<() => void> {
  if (partialRunning >= PARTIAL_PAGES_AT_ONCE) {
    await new Promise<void>((start) => {
      partialWaiting.push({ depth, rank, seq: partialSeq++, start });
      partialWaiting.sort((a, b) => a.depth - b.depth || a.rank - b.rank || a.seq - b.seq);
    });
  } else partialRunning++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = partialWaiting.shift();
    if (next) next.start();
    else partialRunning--;
  };
}

/** The read of `key` a re-read may extend from `since`, when still whole and fresh. */
function deltaOf(key: string, now: number) {
  const held = planeReads.get(key);
  // A slimmed wrap whose opening the memo has since dropped can only be read again whole.
  const intact = held !== undefined && [...held.wraps.values()].every((w) => !isSlim(w) || slimOpening(w) !== undefined);
  return held && intact && now - held.fullAt < ACCESS_FULL_READ_MS ? held : undefined;
}

function recordPlaneRead(key: string, delta: ReturnType<typeof deltaOf>, fresh: Map<string, NostrEvent>, now: number, readAt: number): Map<string, HeldWrap> {
  const wraps = delta?.wraps ?? new Map<string, HeldWrap>();
  // A wrap already held keeps its object, and so its opening; one opened before is held slim.
  for (const [id, e] of fresh) {
    if (wraps.has(id)) continue;
    wraps.set(id, memoizedOpening(e) !== undefined ? { id, pubkey: e.pubkey, slim: true } : e);
  }
  planeReads.delete(key);
  planeReads.set(key, { fullAt: delta?.fullAt ?? now, readAt, wraps });
  return wraps;
}

function readPlaneFrom(nostr: NPool, url: string, pk: string, onPage?: (wraps: NostrEvent[]) => void): Promise<HeldWrap[]> {
  const key = `${url}|${pk}`;
  let listeners = planePageListeners.get(key);
  if (onPage) {
    if (!listeners) planePageListeners.set(key, (listeners = new Set()));
    listeners.add(onPage);
  }
  let read = planeReadsInFlight.get(key);
  if (!read) {
    // No caller's signal: one caller leaving must not fail the read for the rest.
    read = readPlaneNow(nostr, url, pk).finally(() => planeReadsInFlight.delete(key));
    planeReadsInFlight.set(key, read);
  }
  if (!onPage) return read;
  return read.finally(() => {
    listeners!.delete(onPage);
    if (listeners!.size === 0 && planePageListeners.get(key) === listeners) planePageListeners.delete(key);
  });
}

/**
 * One access plane off one relay, newest first (Vector `plane_wraps_paged`), each plane
 * on its own so one plane's flood can't hide another's deliveries. `until` is inclusive
 * and a page with nothing new is a same-second wall, drained in one wide ask, so a burst
 * sharing a second (a delivery and its history do) can't push the rest of that second
 * past the next page. A page the relay didn't answer (an error, a CLOSED) throws: it
 * must not read as the plane's end.
 */
async function readPlaneNow(nostr: NPool, url: string, pk: string): Promise<HeldWrap[]> {
  const key = `${url}|${pk}`;
  const now = Date.now();
  const delta = deltaOf(key, now);
  const since = delta ? delta.readAt - ACCESS_OVERLAP_SECS : undefined;
  const readAt = nowSecs();
  const never = new AbortController().signal;
  const ask = (bounds: { limit: number; until?: number; since?: number }) =>
    queryRelayStrict(nostr, url, { kinds: [KIND_WRAP], authors: [pk], ...(since !== undefined ? { since } : {}), ...bounds }, never);
  const fresh = new Map<string, NostrEvent>();
  const take = (got: NostrEvent[]) => {
    const added: NostrEvent[] = [];
    for (const e of got) {
      if (fresh.has(e.id)) continue;
      fresh.set(e.id, e);
      added.push(e);
    }
    // A member's key sits on the first page of a flooded plane: hand it on now, not after the walk.
    if (added.length > 0) for (const l of planePageListeners.get(key) ?? []) l(added);
    return added.length;
  };

  let until: number | undefined;
  for (let page = 0; page < ACCESS_PAGES; page++) {
    const got = await ask({ limit: ACCESS_PAGE, ...(until !== undefined ? { until } : {}) });
    const added = take(got);
    if (got.length < ACCESS_PAGE) break;
    if (added === 0 && until !== undefined) {
      take(await ask({ limit: ACCESS_WALL, since: Math.max(until, since ?? 0), until }));
      until -= 1;
      continue;
    }
    until = Math.min(...got.map((e) => e.created_at));
  }
  return [...recordPlaneRead(key, delta, fresh, now, readAt).values()];
}

/**
 * A member's read of one plane off one relay: newest first in growing pages, each through
 * a shared slot ({@link partialSlot}) and taken before the next is asked for, ending once
 * `wanted` says nothing on the plane is owed. Joins a whole read already under way; only
 * a walk that reached the plane's end is recorded as a read of it.
 */
async function readPlaneWanted(
  nostr: NPool,
  url: string,
  pk: string,
  rank: number,
  onPage: ((wraps: NostrEvent[]) => Promise<void>) | undefined,
  wanted: () => boolean,
): Promise<HeldWrap[]> {
  const key = `${url}|${pk}`;
  if (planeReadsInFlight.has(key)) return readPlaneFrom(nostr, url, pk, onPage && ((w) => void onPage(w)));
  const now = Date.now();
  const delta = deltaOf(key, now);
  const since = delta ? delta.readAt - ACCESS_OVERLAP_SECS : undefined;
  const readAt = nowSecs();
  const never = new AbortController().signal;
  const fresh = new Map<string, NostrEvent>();
  /** One ask through a slot, its page taken before the slot is let go. */
  const page = async (depth: number, bounds: { limit: number; until?: number; since?: number }) => {
    const release = await partialSlot(depth, rank);
    try {
      if (!wanted()) return undefined;
      const got = await queryRelayStrict(nostr, url, { kinds: [KIND_WRAP], authors: [pk], ...(since !== undefined ? { since } : {}), ...bounds }, never);
      const added = got.filter((e) => !fresh.has(e.id));
      for (const e of added) fresh.set(e.id, e);
      if (added.length > 0) await onPage?.(added);
      return { got, added: added.length };
    } finally {
      release();
    }
  };
  let until: number | undefined;
  let ended = false;
  for (let depth = 0, covered = 0; covered < PARTIAL_DEPTH; depth++) {
    const limit = partialPageSize(depth);
    const r = await page(depth, { limit, ...(until !== undefined ? { until } : {}) });
    if (!r) break;
    covered += limit;
    if (r.got.length < limit) {
      ended = true;
      break;
    }
    if (r.added === 0 && until !== undefined) {
      if (!(await page(depth, { limit: ACCESS_WALL, since: Math.max(until, since ?? 0), until }))) break;
      until -= 1;
      continue;
    }
    until = Math.min(...r.got.map((e) => e.created_at));
  }
  if (ended) return [...recordPlaneRead(key, delta, fresh, now, readAt).values()];
  return [...(delta?.wraps.values() ?? []), ...[...fresh.values()].filter((e) => !delta?.wraps.has(e.id))];
}

/** `pks` off one relay, a few at a time; throws if any plane went unread. */
async function readPlanesFrom(
  nostr: NPool,
  url: string,
  pks: string[],
  signal: AbortSignal,
  onPage?: (wraps: NostrEvent[]) => Promise<void>,
  collect?: { rank: number; wanted: (pk: string) => boolean },
): Promise<HeldWrap[]> {
  const out: HeldWrap[] = [];
  if (collect) {
    // A member's collection: every plane at once, each page through the shared slots and
    // skipped once any relay has handed over what the plane owed.
    await Promise.all(
      pks.map(async (pk) => {
        if (signal.aborted) throw signal.reason;
        out.push(...(await readPlaneWanted(nostr, url, pk, collect.rank, onPage, () => !signal.aborted && collect.wanted(pk))));
      }),
    );
    return out;
  }
  const queue = [...pks];
  const worker = async () => {
    for (let pk = queue.shift(); pk !== undefined; pk = queue.shift()) {
      if (signal.aborted) throw signal.reason;
      out.push(...(await readPlaneFrom(nostr, url, pk, onPage && ((w) => void onPage(w)))));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PLANES_AT_ONCE, queue.length) }, worker));
  return out;
}

/**
 * Every delivery wrap on the access planes of `channelIds`, opened, each plane paged per
 * relay since any root holder can write a plane and bury one page (Vector
 * `fetch_plane_deliveries`). Throws when no majority read the planes: an unread plane is
 * not an empty one, and the duties deliver to whoever a read finds unserved. `partial`
 * is for a member collecting what was delivered to it: every delivery is checked on its
 * own, so one relay's answer is enough, and only none throws (Vector `plane_wraps_paged`).
 * For the same reason `onOpened` may take each page's deliveries as it arrives: a key on
 * the first page of a flooded plane is usable minutes before the walk ends. Never for the
 * duties, which judge absence and so need the read whole.
 */
export async function readAccessPlanes(
  nostr: NPool,
  community: Community,
  channelIds: readonly string[],
  signal: AbortSignal,
  opts?: {
    partial?: boolean;
    /** Awaited when it returns a promise, before a `wanted` read asks for the next page. */
    onOpened?: (opened: Array<{ channelIdHex: string; opened: OpenedEvent }>) => unknown;
    /**
     * With `partial`: whether anything on this Channel's plane is still owed. Planes are
     * then read a page at a time, the first relay first, and left once nothing is.
     */
    wanted?: (channelIdHex: string) => boolean;
  },
): Promise<Array<{ channelIdHex: string; opened: OpenedEvent }>> {
  const planes = new Map(channelIds.map((id) => [accessPlane(community, hex32(id)).pk, { id, plane: accessPlane(community, hex32(id)) }]));
  const groups = [...planes.values()].map((p) => p.plane);
  // On an auth-gating relay a plane is read AS the plane key (Vector `fetch_plane`).
  registerStreamKeys(groups, community.relays);
  const onOpened = opts?.onOpened;
  const onPage = onOpened
    ? (wraps: NostrEvent[]): Promise<void> => {
        const listed = wraps.flatMap((wrap) => {
          const at = planes.get(wrap.pubkey);
          return at ? [{ wrap, at }] : [];
        });
        return openPlaneWraps(listed).then(async (opened) => {
          const out = listed.flatMap(({ at }, i) => {
            const o = opened[i];
            return o ? [{ channelIdHex: at.id, opened: { ...o } }] : [];
          });
          if (out.length > 0) await onOpened(out);
        }).catch(() => undefined);
      }
    : undefined;
  const wanted = opts?.partial ? opts.wanted : undefined;
  const results = await quorum(
    community.relays.map(async (url, rank) => {
      await whenAuthSettled(url, () => groups);
      return readPlanesFrom(nostr, url, [...planes.keys()], signal, onPage, wanted && { rank, wanted: (pk) => wanted(planes.get(pk)!.id) });
    }),
    ACCESS_QUORUM_GRACE_MS,
  );
  // The relay that answers first is often the one holding nothing: absence is only
  // evidence once a majority has read the planes to their end.
  const answered = results.filter((r) => r !== undefined).length;
  const needed = opts?.partial ? 1 : majorityOf(community.relays.length);
  if (planes.size > 0 && answered < needed) {
    throw new Error(`access planes read on ${answered} of ${community.relays.length} relay(s)`);
  }
  const out: Array<{ channelIdHex: string; opened: OpenedEvent }> = [];
  const seen = new Set<string>();
  const listed: Array<{ wrap: HeldWrap; at: { id: string; plane: ReturnType<typeof accessPlane> } }> = [];
  for (const wrap of results.flatMap((r) => r ?? [])) {
    if (seen.has(wrap.id)) continue;
    seen.add(wrap.id);
    const at = planes.get(wrap.pubkey);
    if (at) listed.push({ wrap, at });
  }
  // Only wraps not opened before; a flooded plane is thousands, and their seals verify in one batch.
  const openings = listed.map(({ wrap }) => (isSlim(wrap) ? slimOpening(wrap) : memoizedOpening(wrap)));
  const fresh: Array<{ wrap: NostrEvent; at: { id: string; plane: ReturnType<typeof accessPlane> } }> = [];
  listed.forEach(({ wrap, at }, i) => {
    if (openings[i] !== undefined) return;
    // Checked before the read; the memo dropping one since would leave a delivery unseen,
    // and the duties would read that as unserved.
    if (isSlim(wrap)) throw new Error("an access plane's opening was dropped mid-read");
    fresh.push({ wrap, at });
  });
  const opened = await openPlaneWraps(fresh);
  const freshOpenings = new Map<HeldWrap, OpenedEvent | null>();
  fresh.forEach(({ wrap }, i) => freshOpenings.set(wrap, opened[i]));
  listed.forEach(({ wrap, at }, i) => {
    const o = openings[i] ?? freshOpenings.get(wrap);
    if (o) out.push({ channelIdHex: at.id, opened: { ...o } });
  });
  slimPlaneReads();
  prunePlaneReads(Date.now(), new Set(community.relays.flatMap((url) => [...planes.keys()].map((pk) => `${url}|${pk}`))));
  return out;
}

/**
 * The Private Channels the fold lets `me` into, with their history, whose key isn't held
 * (Vector `owed_channel_keys`): those keys are delivered on the access plane. Without
 * history the key comes in the rotation that mints the member a fresh epoch, which the
 * rekey walk takes; on the legacy Roster nothing is owed this way.
 */
export function owedChannelKeys(folded: FoldedControl, held: ReadonlySet<string>, me: string): string[] {
  if (!folded.rankedRoster) return [];
  return [...folded.channels.values()]
    .filter((c) => c.isPrivate && !c.deleted && !held.has(c.channelIdHex))
    .filter((c) => isEntitled(folded.roster, folded.ownerHex, me, c.channelIdHex) && readsHistory(folded.roster, folded.ownerHex, me, c.channelIdHex))
    .map((c) => c.channelIdHex)
    .sort();
}

export function useChannelAccess(community: Community | undefined): void {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  const entry = useCommunityEntry(community?.idHex);
  const { mutateAsync: updateList } = useUpdateCommunityList();
  const queryClient = useQueryClient();
  const handled = useRef(new Set<string>());

  const me = user?.pubkey;
  const held = new Set((community?.privateChannels ?? []).map((c) => bytesToHex(c.id)));
  const owed = folded && me ? owedChannelKeys(folded, held, me) : [];
  const owedKey = owed.join(",");

  const query = useQuery({
    queryKey: ["concord", "channel-access", community?.idHex ?? null, community?.rootEpoch.toString() ?? null, owedKey],
    enabled: Boolean(community && owed.length > 0),
    staleTime: 15_000,
    // Not paused in the background: Vector's member reads every 60 s whatever has focus.
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    queryFn: ({ signal }) => readAccessPlanes(nostr, community!, owed, signal, { partial: true }),
  });
  const refetch = useCoalescedRefetch(query.refetch);

  // Every unheld Private Channel's plane, heard live. A delivery on an owed one wakes the
  // read the moment it lands; one on a plane the fold doesn't owe means a holder saw a
  // Grant this fold hasn't (its live event lost), so the Control Plane is read again and
  // the fold it moves makes the Channel owed.
  const unheld = folded?.rankedRoster
    ? [...folded.channels.values()].filter((c) => c.isPrivate && !c.deleted && !held.has(c.channelIdHex)).map((c) => c.channelIdHex).sort()
    : [];
  const unheldKey = unheld.join(",");
  const planePks = useMemo(
    () => (community ? unheld.map((id) => ({ id, pk: accessPlane(community, hex32(id)).pk, owed: owed.includes(id) })) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [community?.idHex, community?.rootEpoch, unheldKey, owedKey],
  );
  useEffect(() => {
    if (!community) return;
    const owner = `access:${community.idHex}`;
    setWatched(owner, community.relays, planePks.map((p) => p.pk));
    return () => setWatched(owner, [], []);
  }, [community, planePks]);
  const lastFreshen = useRef(0);
  const strayHeard = useRef(new Set<string>());
  useWireScopes((scopes) => {
    const landed = planePks.filter((p) => scopes.has(`c2park:${p.pk}`));
    if (landed.some((p) => p.owed)) refetch();
    const stray = landed.filter((p) => !p.owed);
    if (!community || !me || stray.length === 0) return;
    void (async () => {
      // Only a delivery that names me: one to anyone else says nothing about my fold.
      const parked = await peekPendingWraps(stray.map((p) => p.pk)).catch((): NostrEvent[] => []);
      // Once per wrap, and never one older than the Channel's sealed epoch: a relay serving
      // the deliveries of a past entitlement again says nothing new.
      const mine = parked.filter((wrap) => !strayHeard.current.has(wrap.id)).some((wrap) => {
        strayHeard.current.add(wrap.id);
        const at = stray.find((p) => p.pk === wrap.pubkey);
        if (!at) return false;
        try {
          const d = parseDelivery(openWrap(wrap, accessPlane(community, hex32(at.id))));
          const sealed = folded?.channels.get(at.id)?.sealed?.epoch ?? 0n;
          return d?.form === "access" && d.scopeIdHex === at.id && d.newEpoch >= sealed && d.blobs.some((b) => b.locator.toLowerCase() === myLocator(d.deliverer, me, at.id, d.newEpoch));
        } catch {
          return false;
        }
      });
      if (!mine || Date.now() - lastFreshen.current < FRESHEN_GAP_MS) return;
      lastFreshen.current = Date.now();
      logSync("access", `${community.idHex.slice(0, 8)}: a key was delivered to me for a Channel this fold doesn't let me read; reading the Control Plane again`);
      await sweepControl(nostr, community).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: ["concord", "control", community.idHex] });
    })();
  });

  // Holders deliver a few seconds after the change that entitled this member: read again
  // on a backoff, as relays drop the live event, and every 10 s for a while after it when
  // a Channel is newly owed. One owed since before mount may never be delivered.
  const authority = folded?.rankedRoster ? authoritySig(folded) : "";
  const owedSig = useNewlyOwed(folded && me ? owed : undefined);
  const lastOwedSig = useRef<string | undefined>(undefined);
  useEffect(() => {
    const newly = lastOwedSig.current !== undefined && owedSig !== lastOwedSig.current;
    if (owedSig !== undefined) lastOwedSig.current = owedSig;
    // A newly owed Channel is the window's below, which starts with the same backoff.
    if (newly || !authority || owed.length === 0) return;
    refetch();
    return rereadOnBackoff(refetch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authority, owedKey, owedSig]);
  // Live wraps on these planes are already watched above.
  useOwedReread({ owner: undefined, relays: [], pks: [], pending: Boolean(authority) && owed.length > 0, sig: owedSig, refetch, onMount: false });

  useEffect(() => {
    if (!community || !folded || !me || !entry || !query.data?.length) return;
    const nip44 = user?.signer.nip44;
    if (!nip44) return;
    let cancelled = false;
    void (async () => {
      const adopted = new Map<string, { key: Uint8Array; epoch: bigint }>();
      const seen: string[] = [];
      for (const { channelIdHex, opened } of query.data!) {
        const d = parseDelivery(opened);
        if (!d || d.form !== "access" || d.scopeIdHex !== channelIdHex) continue;
        // For a Channel this member holds nothing of, the walk starts at the sealed head.
        const sealed = folded.channels.get(channelIdHex)?.sealed;
        const locator = myLocator(d.deliverer, me, channelIdHex, d.newEpoch);
        const blob = d.blobs.find((b) => b.locator.toLowerCase() === locator);
        if (!blob) continue;
        const admits = accessDeliveryAdmits(folded, sealed, channelIdHex, me, d.deliverer, d.newEpoch);
        seen.push(`#${channelIdHex.slice(0, 8)} e${d.newEpoch} (sealed e${sealed?.epoch ?? "-"})${admits ? "" : " not admitted"}`);
        if (!admits) continue;
        const purpose = `access:${channelIdHex}:${d.newEpoch}`;
        if (refusedBefore(purpose, d.deliverer, blob.wrapped)) continue;
        try {
          const plain = await nip44.decrypt(d.deliverer, blob.wrapped);
          const key = decodeWrappedKey(base64ToBytes(plain), hex32(channelIdHex), d.newEpoch);
          if (accessKeyRefuted(sealed, channelIdHex, d.newEpoch, key)) {
            noteRefused(purpose, d.deliverer, blob.wrapped);
            continue;
          }
          const prev = adopted.get(channelIdHex);
          if (!prev || d.newEpoch > prev.epoch) adopted.set(channelIdHex, { key, epoch: d.newEpoch });
        } catch {
          // a blob that won't open is never a verdict
          noteRefused(purpose, d.deliverer, blob.wrapped);
        }
      }
      if (seen.length > 0) logSync("access", `${community.idHex.slice(0, 8)}: owed ${owed.length}; my blobs: ${seen.join(", ")}`);
      if (cancelled || adopted.size === 0) return;
      const fresh = [...adopted].filter(([id, k]) => !handled.current.has(`${id}:${k.epoch}`));
      if (fresh.length === 0) return;
      logSync("access", `${community.idHex.slice(0, 8)}: adopting ${fresh.map(([id, k]) => `#${id.slice(0, 8)} e${k.epoch}`).join(", ")}`);
      for (const [id, k] of fresh) handled.current.add(`${id}:${k.epoch}`);
      const channels = [...adopted].map(([id, k]) => ({ id, key: bytesToHex(k.key), epoch: Number(k.epoch), name: "" }));
      // Merged at write time, so a key the list gained since `entry` was read survives, and
      // the key a newer epoch replaces stays as a prior.
      await updateList({ type: "refresh-channels", communityId: community.idHex, channels, upsert: true }).catch(() => {
        for (const [id, k] of fresh) handled.current.delete(`${id}:${k.epoch}`);
      });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [community?.idHex, folded, me, query.data, entry?.added_at]);
}

/** How often a member re-reads history deliveries when nothing moved (Vector `HISTORY_COLLECT_PERIOD_MS`). */
const HISTORY_COLLECT_MS = 10 * 60_000;

/**
 * Collect the earlier epochs delivered read-only to this member on each Private
 * Channel they hold READ_MESSAGE_HISTORY in (CORD-03 §5, Vector `collect_history`):
 * only from a deliverer the fold lets in, only epochs this device can't read already.
 */
export function useHistoryAccess(community: Community | undefined): void {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  const me = user?.pubkey;
  const heldKeys = community?.privateChannels ?? [];
  const reads = folded?.rankedRoster && me
    ? heldKeys
        .map((c) => bytesToHex(c.id))
        .filter((id) => folded.channels.get(id)?.isPrivate && (channelPermissions(folded.roster, folded.ownerHex, me, id, true) & Permissions.READ_MESSAGE_HISTORY) !== 0n)
        .sort()
    : [];
  const readsKey = reads.join(",");

  useEffect(() => void historyViewsReady(), []);
  const query = useQuery({
    queryKey: ["concord", "history-access", community?.idHex ?? null, community?.rootEpoch.toString() ?? null, readsKey],
    enabled: Boolean(community && reads.length > 0),
    staleTime: HISTORY_COLLECT_MS,
    refetchInterval: HISTORY_COLLECT_MS,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) => readAccessPlanes(nostr, community!, reads, signal, { partial: true }),
  });

  // Holders send history behind the key, so it lands after the read the key started:
  // once a past epoch (they start at 1) goes missing that wasn't before, read just the
  // Channels lacking one again until it arrives.
  const views = useSyncExternalStore(subscribeHistoryViews, historyViewsGeneration);
  const missing = useMemo(() => {
    if (!community) return [];
    return reads.flatMap((id) => {
      const k = heldKeys.find((c) => bytesToHex(c.id) === id);
      if (!k || k.epoch <= 1n) return [];
      const have = new Set([...(k.priors ?? []).map((p) => p.epoch), ...heldHistoryViews(community.idHex, id).map((v) => v.epoch)]);
      const lacks: bigint[] = [];
      for (let e = 1n; e < k.epoch; e++) if (!have.has(e)) lacks.push(e);
      return lacks.length > 0 ? [{ id, lacks }] : [];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [community, readsKey, views]);
  const gaps = missing.map((m) => m.id);
  // An epoch goes missing for the first time on a key landing or a re-add past epochs this
  // member was out for; a rotation moves the old key into the priors and owes nothing new.
  // Kept across root epochs: the main read already follows the planes a rekey moves.
  const historySig = useNewlyOwed(
    community && folded && me ? missing.flatMap(({ id, lacks }) => lacks.map((e) => `${id}:${e}`)) : undefined,
  );
  const gapPks = useMemo(
    () => (community ? gaps.map((id) => accessPlane(community, hex32(id)).pk) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [community?.idHex, community?.rootEpoch, gaps.join(",")],
  );
  const gapsKey = gaps.join(",");
  const gapQuery = useQuery({
    queryKey: ["concord", "history-gaps", community?.idHex ?? null, community?.rootEpoch.toString() ?? null, gapsKey],
    // Read only when the owed reread asks.
    enabled: false,
    queryFn: ({ signal }) => readAccessPlanes(nostr, community!, gaps, signal, { partial: true }),
  });
  const refetchGaps = useCoalescedRefetch(gapQuery.refetch);
  useOwedReread({
    owner: community && `history:${community.idHex}`,
    relays: community?.relays ?? [],
    pks: gapPks,
    pending: gaps.length > 0,
    sig: historySig,
    refetch: refetchGaps,
    onMount: false,
  });

  useEffect(() => {
    const nip44 = user?.signer.nip44;
    const data = [...(query.data ?? []), ...(gapQuery.data ?? [])];
    if (!community || !folded || !me || !nip44 || !data.length) return;
    void (async () => {
      await historyViewsReady();
      for (const idHex of reads) {
        const held = heldKeys.find((c) => bytesToHex(c.id) === idHex);
        if (!held) continue;
        const deliveries = data.filter((d) => d.channelIdHex === idHex).flatMap((d) => parseHistoryDelivery(d.opened, idHex) ?? []);
        if (deliveries.length === 0) continue;
        await adoptHistoryDeliveries(deliveries, {
          communityIdHex: community.idHex,
          channelIdHex: idHex,
          me,
          currentEpoch: held.epoch,
          heldEpochs: new Set((held.priors ?? []).map((p) => p.epoch)),
          trusted: (pk) => pk === folded.ownerHex || (!folded.banned.has(pk) && (channelPermissions(folded.roster, folded.ownerHex, pk, idHex, true) & Permissions.VIEW_CHANNEL) !== 0n),
          decrypt: (pk, wrapped) => nip44.decrypt(pk, wrapped),
        });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [community?.idHex, folded, me, query.data, gapQuery.data]);
}
