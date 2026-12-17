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
import { accessDeliveryAdmits, accessKeyRefuted, accessPlane, compactDeliveryFor, parseDelivery } from "@/concord/lib/delivery";
import { bytesToHex, hex32, type GroupKey } from "@/concord/lib/derive";
import { KIND_REKEY, KIND_WRAP } from "@/concord/lib/kinds";
import { decodeWrappedKey, myLocator, parseRekeyBlobs, uniqueTag } from "@/concord/lib/rekey";
import { base64ToBytes } from "@/lib/base64";
import { isEntitled, readsHistory } from "@/concord/lib/channelAccess";
import { channelPermissions, Permissions } from "@/concord/lib/roles";
import type { FoldedControl } from "@/concord/lib/control";
import { adoptHistoryDeliveries, heldHistoryViews, historyViewsGeneration, historyLocator, historyViewsReady, parseHistoryDelivery, subscribeHistoryViews } from "@/concord/lib/history";
import { sweepControl, whenAuthSettled } from "@/concord/lib/planeSync";
import { registerStreamKeys } from "@/concord/lib/streamAuth";
import { peekPendingWraps } from "@/concord/lib/rumorStore";
import { openWrap, openWrapsBatched, type OpenedEvent, type OpenedWireEvent } from "@/concord/lib/stream";
import { idIsHash, verifyEventsOnce } from "@/lib/verifyCache";
import { getArmadaDB } from "@/lib/db/armadaDB";
import { fetchRelayInfoDoc, relayInfoCache, relayListsNip } from "@/hooks/useRelayInfo";
import { relayFrameAt } from "@/lib/relayActivity";
import { isHotAuthor } from "@/lib/hotAuthors";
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
 * A page fails after this long with nothing arriving while the relay's connection is down.
 * While it is open a page is waited for (`queryRelayStrict`): a plane's deliveries run
 * ~55 KB a wrap, every relay's pages share a phone's one radio, and a page given up on
 * still arrives, to be asked for again.
 */
const PLANE_PAGE_TIMEOUT_MS = 25_000;
/**
 * What a page may take in all, still arriving: only a relay trickling forever reaches it.
 * A page of large deliveries is ~8 MB, several minutes of a phone's share of the link.
 */
const PLANE_PAGE_CEILING_MS = 15 * 60_000;
/** How long a read waits for a majority once one relay has answered: past a page's timeout. */
export const ACCESS_QUORUM_GRACE_MS = PLANE_PAGE_TIMEOUT_MS + 5_000;

/**
 * A relay's plane wraps already read (and stored, below). Planes are re-read on a minute's
 * timer by several hooks and a wrap never changes, so a plane read whole in the last
 * {@link ACCESS_FULL_READ_MS} is read again only from {@link ACCESS_OVERLAP_SECS}
 * before the last read began (publisher clock skew; CORD-01 forbids backdating). Past it
 * the relay's count of the plane decides between renewing the read and reading it whole.
 */
const ACCESS_FULL_READ_MS = 6 * 60 * 60_000;
const ACCESS_OVERLAP_SECS = 3600;
/**
 * `floor`: 0 for a read to the plane's end; for one the page cap cut short, the second it is
 * complete down to. What lies below it is unread, so absence there says nothing.
 */
interface PlaneRead {
  fullAt: number;
  readAt: number;
  wraps: Map<string, HeldWrap>;
  floor: number;
  stored?: PersistedRead;
}
const planeReads = new Map<string, PlaneRead>();

/**
 * Plane reads outlive the page, since a wrap never changes: each relay's read of a plane
 * as `c2pr:<me>:<pk>:<url>` and each wrap's opening (as {@link openedPlaneWraps} holds
 * it) as `c2pw:<me>:<pk>:<wrapId>`. A launch then reads only what arrived since, as a
 * session's second read does, where it read every plane whole off every relay: 122 MB
 * on one account, 47 MB of deliveries each served by several relays.
 */
const PLANE_WRAP_KV = "c2pw:";
const PLANE_READ_KV = "c2pr:";
/**
 * A read's times and floor, moved since its record was stored (`c2pt:<me>:<pk>:<url>`): the
 * record names every wrap (~29 KB on a busy plane), and most reads find nothing new.
 */
const PLANE_TIMES_KV = "c2pt:";
/** `n`: the length of the record's `ids`, so times kept for another record are never taken for this one's. */
type ReadTimes = Pick<PersistedRead, "f" | "r" | "c"> & { n: number };
/** A stored opening, and its wrap's `created_at` (absent in ones stored before it was kept). */
interface StoredOpening {
  o: OpenedEvent | null;
  a?: number;
}
/**
 * A read's record: `fullAt` (ms), `readAt` (s) and its wraps' ids, each its first
 * {@link ID_PREFIX} digits, sorted. A whole read cut off part-way is stored as a walk
 * (`u`, `p`): begun at `r`, it holds everything down to `u` (inclusive) over `p` pages,
 * and a later launch goes on from there rather than from the top.
 */
interface PersistedRead {
  f: number;
  r: number;
  ids: string;
  u?: number;
  p?: number;
  /** {@link PlaneRead}'s `floor`; absent in records from before it was kept. */
  c?: number;
}
const ID_PREFIX = 16;
/** A record is written again for `readAt` alone once it has moved this far: an older one only widens the next delta. */
const PLANE_READ_PERSIST_SECS = 30 * 60;
/** A plane no read has recorded in this long leaves the store (a retired root epoch, a Community left). */
const PLANE_STORE_IDLE_SECS = 30 * 24 * 60 * 60;
/** Planes (`me|pk`) whose stored reads this session has loaded, or is loading; one per plane read. */
const hydratedPlanes = new Map<string, Promise<void>>();
/** Whole reads cut off part-way, by `url|pk`, as loaded or left by this session: what a read goes on from. */
interface PlaneWalk {
  readAt: number;
  until: number;
  pages: number;
  ids: Set<string>;
}
const planeWalks = new Map<string, PlaneWalk>();
/** Bumped on logout, so a load or write begun before it doesn't land after it. */
let planeGeneration = 0;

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

/** A memoized opening `me` may be handed: one held whole, or compacted for `me`. */
function servesFor(hit: { for?: string } | undefined, me: string | undefined): boolean {
  return hit !== undefined && (hit.for === undefined || hit.for === me);
}

/** The memoized opening of a slimmed wrap; `undefined` once the memo has dropped it. */
function slimOpening(wrap: SlimWrap, me: string | undefined): OpenedEvent | null | undefined {
  const hit = openedPlaneWraps.get(wrap.id);
  return hit && hit.pk === wrap.pubkey && servesFor(hit, me) ? hit.opened : undefined;
}

/** The plane a read is of, from its `url|pk` key: every wrap on it is the plane's. */
const planeOf = (key: string) => key.slice(key.lastIndexOf("|") + 1);

/**
 * Replace every held wrap whose opening is now memoized for `me` with its {@link SlimWrap},
 * which shares its plane's pubkey string rather than holding a copy of its own.
 */
function slimPlaneReads(me: string | undefined): void {
  for (const key of planeReads.keys()) slimRead(key, me);
}

function slimRead(key: string, me: string | undefined): void {
  const read = planeReads.get(key);
  if (!read) return;
  const pk = planeOf(key);
  for (const [id, wrap] of read.wraps) {
    if (isSlim(wrap)) continue;
    const hit = openedPlaneWraps.get(id);
    if (hit && hit.pk === wrap.pubkey && servesFor(hit, me)) read.wraps.set(id, { id, pubkey: wrap.pubkey === pk ? pk : wrap.pubkey, slim: true });
  }
}

/**
 * Open what one relay's finished read of a plane holds whole and store the read, without
 * waiting for its round: on a slow link a round outlasts the session, and a read stored
 * only at the round's end was downloaded again at every launch.
 */
async function settlePlaneRead(key: string, plane: GroupKey, me: string): Promise<void> {
  const read = planeReads.get(key);
  if (!read) return;
  const release = holdPlanes([planeOf(key)]);
  try {
    const whole = [...read.wraps.values()].filter((w): w is NostrEvent => !isSlim(w));
    if (whole.length > 0) await openPlaneWraps(whole.map((wrap) => ({ wrap, at: { plane } })), me).catch(() => undefined);
    slimRead(key, me);
    persistPlaneReads(me, [key]);
  } finally {
    release();
  }
}
/**
 * Whole wraps {@link planeReads} holds across every plane (ciphertext, up to ~28 KB
 * each); only a copy whose opening isn't memoized stays whole.
 */
export const PLANE_READS_MAX_WRAPS = 4096;
/**
 * Entries held in all, slim ones included (~150 B each). A read dropped here is loaded
 * from the store again by the plane's next read; one never stored is read WHOLE, every
 * page, so the cap stays above what a busy account holds.
 */
export const PLANE_READS_MAX_HELD = 131_072;

function wholeIn(read: { wraps: Map<string, HeldWrap> }): number {
  let whole = 0;
  for (const wrap of read.wraps.values()) if (!isSlim(wrap)) whole++;
  return whole;
}

/** Drop a read from memory; the plane's next read takes it from the store again ({@link hydratePlanes}). */
function dropPlaneRead(key: string): void {
  planeReads.delete(key);
  const pk = planeOf(key);
  for (const at of hydratedPlanes.keys()) if (planeOf(at) === pk) hydratedPlanes.delete(at);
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
    if (!keep.has(key) && now - read.fullAt >= ACCESS_FULL_READ_MS) dropPlaneRead(key);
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
    dropPlaneRead(key);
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
const openedPlaneWraps = new Map<string, PlaneOpening>();
/**
 * Chars of openings held once no read uses them. Past it whole planes go, least recently
 * read first, and come back from the store: dropping single openings left every plane
 * missing one to be fetched whole again and written back, which pushed out the next
 * plane's, for as long as the app ran.
 */
const OPENINGS_BUDGET = 48_000_000;
let openingsBudget = OPENINGS_BUDGET;
/** Openings held in all, in-use planes included: only a flood reaches it. */
const OPENED_PLANE_WRAPS_MAX = 131_072;
let openedChars = 0;
/** Planes being read, by how many reads: their openings stay. */
const planesInUse = new Map<string, number>();
/** Planes with openings held, least recently read first. */
const planesByUse = new Set<string>();

/** Test seam: the chars of openings held past their reads. */
export function _configureOpeningsBudgetForTests(chars = OPENINGS_BUDGET): void {
  openingsBudget = chars;
}

/** Keep `pks`' openings until the returned release. */
function holdPlanes(pks: readonly string[]): () => void {
  for (const pk of pks) {
    planesInUse.set(pk, (planesInUse.get(pk) ?? 0) + 1);
    planesByUse.delete(pk);
    planesByUse.add(pk);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const pk of pks) {
      const left = (planesInUse.get(pk) ?? 1) - 1;
      if (left > 0) planesInUse.set(pk, left);
      else planesInUse.delete(pk);
    }
    trimOpenings();
  };
}

/**
 * Drop the least recently read planes past the budget, openings and reads together, so
 * the next read of one loads both from the store ({@link hydratePlanes}) and asks the
 * relays only for what arrived since.
 */
function trimOpenings(): void {
  if (openedChars <= openingsBudget) return;
  const held = new Map<string, number>();
  for (const hit of openedPlaneWraps.values()) held.set(hit.pk, (held.get(hit.pk) ?? 0) + hit.size);
  const drop = new Set<string>();
  let chars = openedChars;
  for (const pk of planesByUse) {
    if (chars <= openingsBudget) break;
    if (planesInUse.has(pk)) continue;
    drop.add(pk);
    chars -= held.get(pk) ?? 0;
  }
  if (drop.size === 0) return;
  for (const [id, hit] of openedPlaneWraps) if (drop.has(hit.pk)) forgetOpening(id, hit);
  for (const map of [planeReads, planeWalks, memberWalks, hydratedPlanes, historyHeld]) {
    for (const key of map.keys()) if (drop.has(planeOf(key))) map.delete(key);
  }
  for (const pk of drop) planesByUse.delete(pk);
}

/** A memoized opening; `at` is its wrap's `created_at`, which places a slim wrap on its plane ({@link PlaneOpened}'s `deep`). */
interface PlaneOpening {
  pk: string;
  opened: OpenedEvent | null;
  for?: string;
  stored?: boolean;
  at?: number;
  /** Its chars, as {@link openingsBudget} counts them. */
  size: number;
}

function openingSize(opened: OpenedEvent | null): number {
  if (!opened) return 200;
  let size = 400 + opened.content.length;
  for (const tag of opened.tags) for (const part of tag) size += part.length;
  return size;
}

function storedOpening(hit: PlaneOpening): StoredOpening {
  return { o: hit.opened, ...(hit.at !== undefined ? { a: hit.at } : {}) };
}

/**
 * By `me|pk`: the locators of past-epoch deliveries to others held whole. One sender's
 * deliveries of an epoch to a member share a locator, and a device that forgot what it had
 * sent sent it all again at every launch: on one account nine in ten were such repeats.
 */
const historyHeld = new Map<string, Set<string>>();

/** Whether `opened` only repeats past-epoch deliveries to others this plane's openings already show. */
function repeatsHistory(pk: string, opened: OpenedEvent | null, me: string | undefined): boolean {
  if (!opened || !me || opened.kind !== KIND_REKEY || uniqueTag(opened.tags, "delivery") !== "history") return false;
  const blobs = parseRekeyBlobs(opened.content);
  // Compacted for `me`, so a blob with ciphertext is theirs: another copy may open where one didn't.
  if (!blobs || blobs.some((b) => b.wrapped !== "")) return false;
  const key = `${me}|${pk}`;
  let held = historyHeld.get(key);
  if (!held) historyHeld.set(key, (held = new Set()));
  const before = held.size;
  for (const b of blobs) held.add(b.locator.toLowerCase());
  return held.size === before;
}

function forgetOpening(id: string, hit: PlaneOpening): void {
  openedPlaneWraps.delete(id);
  openedChars -= hit.size;
}

/** Hold a wrap's opening; a repeat ({@link repeatsHistory}) keeps only its id and time, as one that opens as nothing. */
function memoizeOpening(id: string, entry: Omit<PlaneOpening, "size">): void {
  const prior = openedPlaneWraps.get(id);
  const again = prior !== undefined && prior.for === entry.for && prior.pk === entry.pk;
  const spent = again ? prior.opened === null : repeatsHistory(entry.pk, entry.opened, entry.for);
  const opening = spent && entry.opened ? { ...entry, opened: null, at: entry.at ?? entry.opened.createdAt } : entry;
  if (prior) openedChars -= prior.size;
  else if (openedPlaneWraps.size >= OPENED_PLANE_WRAPS_MAX) {
    const [[oldest, hit]] = openedPlaneWraps;
    forgetOpening(oldest, hit);
    // What it showed was sent is no longer held.
    for (const key of historyHeld.keys()) if (planeOf(key) === hit.pk) historyHeld.delete(key);
  }
  const size = openingSize(opening.opened);
  openedPlaneWraps.set(id, { ...opening, size });
  openedChars += size;
  planesByUse.add(opening.pk);
}
/** Openings under way, by wrap id: a copy arriving meanwhile waits for it. Settled ones are deleted. */
const openingPlaneWraps = new Map<string, { pk: string; opened: Promise<OpenedEvent | null>; for?: string }>();

function withoutSeal(opened: OpenedWireEvent | undefined): OpenedEvent | null {
  if (!opened) return null;
  const { seal: _seal, ...rest } = opened;
  return rest;
}

function memoizedOpening(wrap: NostrEvent, me: string | undefined): OpenedEvent | null | undefined {
  const hit = openedPlaneWraps.get(wrap.id);
  return hit && hit.pk === wrap.pubkey && servesFor(hit, me) && idIsHash(wrap) ? hit.opened : undefined;
}

/**
 * An opening as the memo keeps it for `me`: a delivery holds only `me`'s ciphertext
 * ({@link compactDeliveryFor}). Without an account it is kept whole, for anyone.
 */
function openingFor(opened: OpenedWireEvent | undefined, me: string | undefined): OpenedEvent | null {
  const o = withoutSeal(opened);
  return o && me ? compactDeliveryFor(o, me) : o;
}
/**
 * Open plane wraps, memoizing each whose id is its hash; `null` for one that doesn't
 * open. One already memoized (opened by an earlier page or read) is answered from the memo.
 */
async function openPlaneWraps(items: ReadonlyArray<{ wrap: NostrEvent; at: { plane: GroupKey } }>, me: string | undefined): Promise<Array<OpenedEvent | null>> {
  const out: Array<OpenedEvent | null | undefined> = items.map(({ wrap }) => memoizedOpening(wrap, me));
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
    if (pending && pending.pk === wrap.pubkey && servesFor(pending, me) && idIsHash(wrap)) joined.push(pending.opened.then((o) => void (out[i] = o)));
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
      const entry = { pk: wrap.pubkey, opened: run.then((all) => openingFor(all[j], me), () => null), ...(me ? { for: me } : {}) };
      openingPlaneWraps.set(wrap.id, entry);
      void entry.opened.finally(() => {
        if (openingPlaneWraps.get(wrap.id) === entry) openingPlaneWraps.delete(wrap.id);
      });
    }
    const opened = await run;
    todo.forEach(({ item: { wrap }, i }, j) => {
      const o = openingFor(opened[j], me);
      out[i] = o;
      if (!idIsHash(wrap)) return;
      memoizeOpening(wrap.id, { pk: wrap.pubkey, opened: o, ...(me ? { for: me } : {}), at: wrap.created_at });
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
  openedChars = 0;
  planesByUse.clear();
  historyHeld.clear();
  openingPlaneWraps.clear();
  planeReadsInFlight.clear();
  hydratedPlanes.clear();
  planeWalks.clear();
  memberWalks.clear();
  memberWalksInFlight.clear();
  for (const race of planeRaces.values()) clearTimeout(race.timer);
  planeRaces.clear();
  for (const finish of [...hotWalkWaiters]) finish();
  planeFetches.clear();
  unreconciling.clear();
  planeGeneration++;
  swept = "";
}

/**
 * Load `pks`' stored reads and openings for `me`, once a session each, before a read
 * decides between whole and delta. A read in memory wins; a record naming a wrap whose
 * opening isn't stored is left out, so that relay is read whole. A read begun while a
 * plane loads waits for it: the readers of the planes all start at launch.
 */
function hydratePlanes(me: string, pks: readonly string[]): Promise<void> {
  const loads = new Set<Promise<void>>();
  const todo: string[] = [];
  for (const pk of pks) {
    const load = hydratedPlanes.get(`${me}|${pk}`);
    if (load) loads.add(load);
    else todo.push(pk);
  }
  if (todo.length > 0) {
    const load = loadPlanes(me, todo).catch(() => undefined);
    for (const pk of todo) hydratedPlanes.set(`${me}|${pk}`, load);
    loads.add(load);
  }
  return loads.size === 0 ? Promise.resolve() : Promise.all(loads).then(() => undefined);
}

async function loadPlanes(me: string, todo: readonly string[]): Promise<void> {
  const generation = planeGeneration;
  const kv = getArmadaDB().kv;
  await Promise.all(todo.map(async (pk) => {
    const wrapsAt = `${PLANE_WRAP_KV}${me}:${pk}:`;
    const readsAt = `${PLANE_READ_KV}${me}:${pk}:`;
    const timesAt = `${PLANE_TIMES_KV}${me}:${pk}:`;
    const [wraps, reads, times] = await Promise.all([
      kv.list<StoredOpening>({ prefix: wrapsAt }),
      kv.list<PersistedRead>({ prefix: readsAt }),
      kv.list<ReadTimes>({ prefix: timesAt }),
    ]).catch(() => [[], [], []] as const);
    if (generation !== planeGeneration) return;
    const movedTo = new Map<string, ReadTimes>();
    for (const { key, value } of times) movedTo.set(key.slice(timesAt.length), value);
    const byPrefix = new Map<string, string>();
    for (const { key, value } of wraps) {
      const id = key.slice(wrapsAt.length);
      byPrefix.set(id.slice(0, ID_PREFIX), id);
      const hit = openedPlaneWraps.get(id);
      const at = typeof value?.a === "number" ? value.a : undefined;
      if (hit && hit.pk === pk && hit.for === me) {
        hit.stored = true;
        hit.at ??= at;
      } else if (!hit) memoizeOpening(id, { pk, opened: value?.o ?? null, for: me, stored: true, ...(at !== undefined ? { at } : {}) });
    }
    for (const { key, value: record } of reads) {
      const at = `${key.slice(readsAt.length)}|${pk}`;
      if (planeReads.has(at) || typeof record?.ids !== "string") continue;
      // Only times later than the record's are of the same wraps: a record is stored with its own.
      const moved = movedTo.get(key.slice(readsAt.length));
      const value: PersistedRead = moved && record.u === undefined && moved.n === record.ids.length && moved.r > record.r ? { ...record, f: moved.f, r: moved.r, c: moved.c } : record;
      const held = new Map<string, HeldWrap>();
      for (let i = 0; i < value.ids.length; i += ID_PREFIX) {
        const id = byPrefix.get(value.ids.slice(i, i + ID_PREFIX));
        if (!id) break;
        held.set(id, { id, pubkey: pk, slim: true });
      }
      if (held.size * ID_PREFIX !== value.ids.length) continue;
      if (value.u !== undefined) {
        if (!planeWalks.has(at)) planeWalks.set(at, { readAt: value.r, until: value.u, pages: value.p ?? 0, ids: new Set(held.keys()) });
      } else planeReads.set(at, { fullAt: value.f, readAt: value.r, wraps: held, floor: value.c ?? unmarkedFloor(held), stored: value });
    }
  }));
  // Off the boot's reads: only a plane unread for a month is touched.
  if (swept !== me) setTimeout(() => void sweepStalePlanes(me, generation), PLANE_SWEEP_DELAY_MS);
}

/** The floor of a stored read that kept none: one as large as the page cap may have been cut at its oldest wrap. */
function unmarkedFloor(wraps: ReadonlyMap<string, HeldWrap>): number {
  if (wraps.size < PARTIAL_DEPTH) return 0;
  let oldest = Infinity;
  for (const id of wraps.keys()) oldest = Math.min(oldest, openedPlaneWraps.get(id)?.at ?? Infinity);
  return Number.isFinite(oldest) ? oldest : 0;
}

/**
 * Store `keys`' reads for `me`: each opening not stored yet, then the read's record.
 * Only a read whose every wrap is held slim for `me` (its opening memoized), so a
 * stored read is one a later launch can extend.
 */
function persistPlaneReads(me: string, keys: readonly string[]): void {
  const kv = getArmadaDB().kv;
  const generation = planeGeneration;
  for (const key of keys) {
    const read = planeReads.get(key);
    if (!read) continue;
    const pk = planeOf(key);
    const hits: Array<{ id: string; hit: NonNullable<ReturnType<typeof openedPlaneWraps.get>> }> = [];
    for (const [id, wrap] of read.wraps) {
      const hit = openedPlaneWraps.get(id);
      if (!isSlim(wrap) || !hit || hit.pk !== pk || hit.for !== me) break;
      hits.push({ id, hit });
    }
    if (hits.length !== read.wraps.size) continue;
    const record: PersistedRead = { f: read.fullAt, r: read.readAt, ids: hits.map(({ id }) => id.slice(0, ID_PREFIX)).sort().join(""), c: read.floor };
    const prev = read.stored;
    if (prev && prev.f === record.f && prev.ids === record.ids && (prev.c ?? record.c) === record.c && record.r - prev.r < PLANE_READ_PERSIST_SECS) continue;
    for (const { id, hit } of hits) {
      if (hit.stored) continue;
      hit.stored = true;
      void kv.set(`${PLANE_WRAP_KV}${me}:${pk}:${id}`, storedOpening(hit)).catch(() => void (hit.stored = false));
    }
    read.stored = record;
    const url = key.slice(0, key.lastIndexOf("|"));
    const only: ReadTimes = { f: record.f, r: record.r, c: record.c, n: record.ids.length };
    const sameWraps = prev?.ids === record.ids && record.r > prev.r;
    const write = sameWraps ? kv.set(`${PLANE_TIMES_KV}${me}:${pk}:${url}`, only) : kv.set(`${PLANE_READ_KV}${me}:${pk}:${url}`, record);
    void write.catch(() => {
      if (generation === planeGeneration && read.stored === record) read.stored = prev;
    });
  }
}

/** Drop from the store every plane no read of `me`'s has recorded in {@link PLANE_STORE_IDLE_SECS}; once a session. */
let swept = "";
const PLANE_SWEEP_DELAY_MS = 120_000;
async function sweepStalePlanes(me: string, generation: number): Promise<void> {
  if (swept === me || generation !== planeGeneration) return;
  swept = me;
  const kv = getArmadaDB().kv;
  try {
    const at = `${PLANE_READ_KV}${me}:`;
    const reads = await kv.list<PersistedRead>({ prefix: at });
    const timesAt = `${PLANE_TIMES_KV}${me}:`;
    const times = await kv.list<ReadTimes>({ prefix: timesAt });
    const newest = new Map<string, number>();
    for (const { key, value } of times) {
      const pk = key.slice(timesAt.length, timesAt.length + 64);
      newest.set(pk, Math.max(newest.get(pk) ?? 0, value?.r ?? 0));
    }
    for (const { key, value } of reads) {
      const pk = key.slice(at.length, at.length + 64);
      newest.set(pk, Math.max(newest.get(pk) ?? 0, value?.r ?? 0));
    }
    const floor = nowSecs() - PLANE_STORE_IDLE_SECS;
    for (const [pk, r] of newest) {
      if (r >= floor || generation !== planeGeneration) continue;
      const drop = [
        ...reads.filter(({ key }) => key.startsWith(`${at}${pk}:`)).map(({ key }) => key),
        ...times.filter(({ key }) => key.startsWith(`${timesAt}${pk}:`)).map(({ key }) => key),
        ...(await kv.list({ prefix: `${PLANE_WRAP_KV}${me}:${pk}:` })).map(({ key }) => key),
      ];
      await Promise.all(drop.map((key) => kv.delete(key)));
    }
  } catch {
    /* best-effort: what stays is only read again */
  }
}

/**
 * One page off one relay that THROWS on a CLOSED (auth-required, rate-limited) or a
 * timeout, where `query` would answer an empty page.
 */
export function queryRelayStrict(nostr: NPool, url: string, filter: NostrFilter, signal: AbortSignal, onEvent?: () => void): Promise<NostrEvent[]> {
  const relay = nostr.relay(url) as ReturnType<NPool["relay"]> & {
    queryStrict?: (filters: NostrFilter[], opts?: { signal?: AbortSignal; idleMs?: number; onEvent?: () => void }) => Promise<NostrEvent[]>;
  };
  if (!relay.queryStrict) return relay.query([filter], { signal: AbortSignal.any([signal, AbortSignal.timeout(PLANE_PAGE_TIMEOUT_MS)]) });
  return relay.queryStrict([filter], { signal: AbortSignal.any([signal, AbortSignal.timeout(PLANE_PAGE_CEILING_MS)]), idleMs: PLANE_PAGE_TIMEOUT_MS, ...(onEvent ? { onEvent } : {}) });
}

/** Plane reads in flight, by `url|pk`: every hook re-reading a plane shares one. */
const planeReadsInFlight = new Map<string, Promise<HeldWrap[]>>();
/** Who wants each page of an in-flight plane read as it arrives, by `url|pk`. */
const planePageListeners = new Map<string, Set<(wraps: NostrEvent[]) => void>>();
/** Planes read at once off one relay; pages past the queue's bulk window wait there (`reqScheduler.ts`). */
const PLANES_AT_ONCE = 4;

/**
 * A member's collection (`wanted`) pages a plane in growing pages and stops once nothing
 * on it is owed: its key is the plane's newest delivery (a minting delivery to ~600
 * members is 13 parts), and a ~55 KB wrap shares the radio with every relay's. As deep
 * in all as a whole read. The first page is every relay's probe ({@link PlaneRace}).
 */
const PARTIAL_PAGE_SIZES = [4, 16, 50];
const partialPageSize = (depth: number) => PARTIAL_PAGE_SIZES[depth] ?? ACCESS_PAGE;
/** A member's pages that are on screen for the open Channel (`hotAuthors.ts`): the first ones, where its key usually is. */
export const KEY_READ_HOT_LIMIT = Math.max(...PARTIAL_PAGE_SIZES);
const PARTIAL_DEPTH = ACCESS_PAGES * ACCESS_PAGE;
/**
 * How deep a member's walk surely reaches: {@link PARTIAL_DEPTH}, less a margin for the
 * wraps each page boundary's second repeats. A delivery below it can't be found by a device
 * that never read it, so it serves nobody new ({@link readAccessPlanes}' `deep`).
 */
export const MEMBER_WALK_REACH = Math.floor(PARTIAL_DEPTH * 0.9);
/**
 * Pages a member's collection asks for at once across every relay, shallowest first and
 * then by relay: every relay's first page comes before anyone's second, so one relay
 * missing a delivery (or slow, or flooded) costs a round, while a page a relay answered
 * lets the rest skip that plane.
 */
const PARTIAL_PAGES_AT_ONCE = 6;
/**
 * How long a page holds its slot unanswered. It still waits for its answer (a relay reads
 * a CLOSE only after answering), but one queued behind another reader's large pages must
 * not hold up every other plane's ask: six such pages stalled every key read for minutes.
 */
const PARTIAL_SLOT_HOLD_MS = 8_000;
let partialSlotHoldMs = PARTIAL_SLOT_HOLD_MS;

/** Test seam: how long a member's page holds its slot unanswered. */
export function _configurePartialSlotHoldForTests(ms = PARTIAL_SLOT_HOLD_MS): void {
  partialSlotHoldMs = ms;
}
/**
 * Member walks of the open Channel's plane under way. Another plane's page waits for them
 * (at most {@link HOT_WALK_YIELD_MS} a page): each page of large wraps shares the phone's
 * link with the key the open room is waiting on.
 */
let hotWalks = 0;
const hotWalkWaiters = new Set<() => void>();
const HOT_WALK_YIELD_MS = 20_000;

function afterHotWalks(yieldMs = HOT_WALK_YIELD_MS): Promise<void> {
  if (hotWalks <= 0) return Promise.resolve();
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      hotWalkWaiters.delete(finish);
      done();
    };
    const timer = Number.isFinite(yieldMs) ? setTimeout(finish, yieldMs) : undefined;
    hotWalkWaiters.add(finish);
  });
}

function hotWalkEnded(): void {
  if (--hotWalks > 0) return;
  for (const finish of [...hotWalkWaiters]) finish();
}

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

/**
 * A member's walk down a plane off one relay that stopped short of its end, by `url|pk`:
 * a landed key re-keys the read and cancels it, and the next read goes on from here (after
 * what arrived since it began) rather than from the top. Restarted on every landing, the
 * open room's key two pages down waited minutes behind first pages read again and again.
 */
interface MemberWalk {
  readAt: number;
  until: number | undefined;
  depth: number;
  covered: number;
  ids: Set<string>;
}
const memberWalks = new Map<string, MemberWalk>();
/**
 * A member's walks of one plane across its relays, by plane. Every relay reads its newest
 * few wraps (the probe), and the one holding the newest reads on alone (a relay that
 * missed the latest deliveries answers first and would lead through junk), to
 * {@link WALK_FAN_PAGES} pages, where a key usually is: another asks a page only once
 * none is on that page or deeper with its answer coming (no first wrap within
 * {@link WALK_FIRST_MS} is a stall; a page arriving slowly is not, as on a phone's link
 * every relay's is). Past them the plane is still owed, so every relay walks it. Read off
 * every relay at once, each page's megabytes came down once per relay, which on a phone's
 * link was most of the wait for the open room's key.
 */
interface PlaneRunner {
  walked: number;
  /** Asking a page, or between it and its next turn; `queued` while it waits for a slot. */
  asking: boolean;
  queued: boolean;
  /** Its page has had a wrap (or is done). */
  heard: boolean;
  movedAt: number;
  /** The newest wrap its probe held. */
  newest: number;
}
interface PlaneRace {
  runners: Map<string, PlaneRunner>;
  waiting: Array<{ url: string; rank: number; depth: number; wanted: () => boolean; go: () => void }>;
  /** A relay walked the lead's pages with the plane still owed: every relay walks it. */
  fanned: boolean;
  /** When the first probe was answered. */
  probedAt: number | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
}
const WALK_FIRST_MS = 6_000;
const WALK_FAN_PAGES = 3;
/** How long past the first probe the rest are waited for before a lead is chosen. */
const PROBE_GRACE_MS = 2_000;
const planeRaces = new Map<string, PlaneRace>();

function joinRace(pk: string, url: string, walked: number): { race: PlaneRace; runner: PlaneRunner } {
  let race = planeRaces.get(pk);
  if (!race) planeRaces.set(pk, (race = { runners: new Map(), waiting: [], fanned: false, probedAt: undefined, timer: undefined }));
  const runner: PlaneRunner = { walked, asking: false, queued: false, heard: false, movedAt: 0, newest: 0 };
  race.runners.set(url, runner);
  if (walked >= 1) race.probedAt ??= Date.now();
  if (walked >= WALK_FAN_PAGES) race.fanned = true;
  return { race, runner };
}

function leaveRace(pk: string, race: PlaneRace, url: string): void {
  race.runners.delete(url);
  settleRace(pk, race);
}

/** `url` walked `walked` pages. */
function raceWalked(pk: string, race: PlaneRace, runner: PlaneRunner, walked: number): void {
  runner.walked = walked;
  if (walked >= 1) race.probedAt ??= Date.now();
  if (walked >= WALK_FAN_PAGES) race.fanned = true;
  if (race.waiting.length > 0) settleRace(pk, race);
}

/** `url`'s turn to ask its next page of the plane. */
function raceTurn(pk: string, race: PlaneRace, url: string, rank: number, depth: number, wanted: () => boolean): Promise<void> {
  const runner = race.runners.get(url);
  if (runner) runner.asking = false;
  return new Promise((go) => {
    race.waiting.push({ url, rank, depth, wanted, go });
    settleRace(pk, race);
  });
}

/** Start every waiter whose turn it is. */
function settleRace(pk: string, race: PlaneRace): void {
  clearTimeout(race.timer);
  race.timer = undefined;
  const now = Date.now();
  const moving = (r: PlaneRunner) => r.asking && (r.queued || r.heard || now < r.movedAt + WALK_FIRST_MS);
  const others = (url: string) => [...race.runners].filter(([u]) => u !== url);
  const newest = (url: string) => race.runners.get(url)?.newest ?? 0;
  // Until every probe is in, or the grace is up, no one leads.
  const probing =
    !race.fanned && [...race.runners.values()].some((r) => r.walked === 0) && (race.probedAt === undefined || now < race.probedAt + PROBE_GRACE_MS);
  // The deepest first: a relay going on down the plane keeps it; then the newest probe.
  for (const w of [...race.waiting].sort((a, b) => b.depth - a.depth || newest(b.url) - newest(a.url) || a.rank - b.rank)) {
    const runner = race.runners.get(w.url);
    let go = !w.wanted();
    if (!go && !race.fanned) go = !probing && !others(w.url).some(([, r]) => moving(r) && r.walked >= w.depth);
    else if (!go) {
      // Not past the lead's pages while a relay that hasn't probed is about to.
      go = w.depth < WALK_FAN_PAGES || !others(w.url).some(([, r]) => r.walked === 0 && moving(r));
    }
    if (!go) continue;
    race.waiting.splice(race.waiting.indexOf(w), 1);
    if (runner) Object.assign(runner, { asking: true, queued: true, heard: false, movedAt: now });
    w.go();
  }
  if (race.waiting.length > 0) {
    // Again when a runner would count as stalled, and soon regardless: a read let go of is no event.
    let next = now + 2_000;
    for (const r of race.runners.values()) if (r.asking && !r.queued && !r.heard) next = Math.min(next, r.movedAt + WALK_FIRST_MS);
    if (probing && race.probedAt !== undefined) next = Math.min(next, race.probedAt + PROBE_GRACE_MS);
    race.timer = setTimeout(() => settleRace(pk, race), Math.max(0, next - now));
  } else if (race.runners.size === 0) planeRaces.delete(pk);
}

/**
 * A member walk under way, by `url|pk`. A read of the same plane waits for it to stop (the
 * cancelled read it replaces ends at its page) and goes on from it, rather than walking the
 * same pages beside it.
 */
const memberWalksInFlight = new Map<string, Promise<unknown>>();

/** The read of `key`, when still whole: a slimmed wrap whose opening the memo has since dropped can only be read again whole. */
function intactRead(key: string, me: string | undefined) {
  const held = planeReads.get(key);
  return held && [...held.wraps.values()].every((w) => !isSlim(w) || slimOpening(w, me) !== undefined) ? held : undefined;
}

/** The read of `key` a re-read may extend from `since`, when still whole and fresh. */
function deltaOf(key: string, now: number, me: string | undefined) {
  const held = intactRead(key, me);
  return held && now - held.fullAt < ACCESS_FULL_READ_MS ? held : undefined;
}

/** How long a relay's count of a plane is waited for; it queues behind the connection's answers. */
const PLANE_COUNT_TIMEOUT_MS = 120_000;

type CountingRelay = ReturnType<NPool["relay"]> & {
  count?: (filters: NostrFilter[], opts?: { signal?: AbortSignal }) => Promise<{ count: number; approximate?: boolean }>;
};

/** Whether `url` may count a plane (NIP-45): not when its handle can't, or its NIP-11 document leaves it out. */
function mayCount(nostr: NPool, url: string): boolean {
  return typeof (nostr.relay(url) as CountingRelay).count === "function" && relayListsNip(url, 45) !== false;
}

/** `pk`'s plane as `url` counts it (NIP-45); undefined when it doesn't answer, or answers only approximately. */
async function countPlane(nostr: NPool, url: string, pk: string): Promise<number | undefined> {
  try {
    const answer = await (nostr.relay(url) as CountingRelay).count!([{ kinds: [KIND_WRAP], authors: [pk] }], { signal: AbortSignal.timeout(PLANE_COUNT_TIMEOUT_MS) });
    return answer && answer.approximate !== true && Number.isSafeInteger(answer.count) ? answer.count : undefined;
  } catch {
    return undefined;
  }
}

function recordPlaneRead(key: string, delta: Omit<PlaneRead, "stored"> | undefined, fresh: Map<string, NostrEvent>, now: number, readAt: number, me: string | undefined, floor = 0): Map<string, HeldWrap> {
  const wraps = delta?.wraps ?? new Map<string, HeldWrap>();
  const pk = planeOf(key);
  // A wrap already held keeps its object, and so its opening; one opened before is held slim.
  for (const [id, e] of fresh) {
    if (wraps.has(id)) continue;
    wraps.set(id, memoizedOpening(e, me) !== undefined ? { id, pubkey: e.pubkey === pk ? pk : e.pubkey, slim: true } : e);
  }
  const stored = planeReads.get(key)?.stored;
  planeReads.delete(key);
  planeReads.set(key, { fullAt: delta?.fullAt ?? now, readAt, wraps, floor: Math.max(delta?.floor ?? 0, floor), ...(stored ? { stored } : {}) });
  return wraps;
}

function readPlaneFrom(nostr: NPool, url: string, pk: string, me: string | undefined, onPage?: (wraps: NostrEvent[]) => void, plane?: GroupKey): Promise<HeldWrap[]> {
  const key = `${url}|${pk}`;
  let listeners = planePageListeners.get(key);
  if (onPage) {
    if (!listeners) planePageListeners.set(key, (listeners = new Set()));
    listeners.add(onPage);
  }
  let read = planeReadsInFlight.get(key);
  if (!read) {
    // No caller's signal: one caller leaving must not fail the read for the rest.
    read = readPlaneNow(nostr, url, pk, me, plane)
      .then((held) => {
        if (me && plane) void settlePlaneRead(key, plane, me);
        return held;
      })
      .finally(() => planeReadsInFlight.delete(key));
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
async function readPlaneNow(nostr: NPool, url: string, pk: string, me: string | undefined, plane?: GroupKey): Promise<HeldWrap[]> {
  const key = `${url}|${pk}`;
  const now = Date.now();
  const readAt = nowSecs();
  const delta = deltaOf(key, now, me);
  if (delta) {
    const since = await pagePlane(nostr, url, pk, delta.readAt - ACCESS_OVERLAP_SECS);
    return [...recordPlaneRead(key, delta, since.wraps, now, readAt, me, since.floor).values()];
  }
  // A whole read cut off before goes on from where it stopped, after what arrived since it began.
  const walk = me && plane ? planeWalks.get(key) : undefined;
  // Only while every opening it holds is too: a held wrap without one can't be served.
  if (walk && ![...walk.ids].every((id) => slimOpening({ id, pubkey: pk, slim: true }, me) !== undefined)) planeWalks.delete(key);
  else if (walk) {
    const above = await pagePlane(nostr, url, pk, walk.readAt - ACCESS_OVERLAP_SECS);
    const below = await walkPlane(nostr, url, pk, me!, plane!, walk);
    const held = new Map<string, HeldWrap>([...walk.ids].map((id) => [id, { id, pubkey: pk, slim: true }]));
    const base = { fullAt: walk.readAt * 1000, readAt: walk.readAt, wraps: held, floor: 0 };
    return [...recordPlaneRead(key, base, new Map([...above.wraps, ...below.wraps]), now, readAt, me, Math.max(above.floor, below.floor)).values()];
  }
  // Past the whole-read window, a read is renewed by its delta when the relay counts exactly what it
  // would then hold (NIP-45): the whole read only ever found that same set again, at every byte of it.
  const stale = mayCount(nostr, url) ? intactRead(key, me) : undefined;
  if (stale) {
    const counted = countPlane(nostr, url, pk);
    const fresh = await pagePlane(nostr, url, pk, stale.readAt - ACCESS_OVERLAP_SECS);
    const held = new Set([...stale.wraps.keys(), ...fresh.wraps.keys()]);
    if ((await counted) === held.size) return [...recordPlaneRead(key, { ...stale, fullAt: now, floor: 0 }, fresh.wraps, now, readAt, me).values()];
  }
  const read = me && plane ? await walkPlane(nostr, url, pk, me, plane) : await pagePlane(nostr, url, pk, undefined);
  return [...recordPlaneRead(key, undefined, read.wraps, now, readAt, me, read.floor).values()];
}

/**
 * A whole read of `pk` off `url`, from the top or from where `from` stopped, each page
 * stored as a walk as it lands ({@link PersistedRead}): on a phone a plane of large
 * deliveries outlasts a session, and a walk begun again from the top never ended.
 */
async function walkPlane(nostr: NPool, url: string, pk: string, me: string, plane: GroupKey, from?: PlaneWalk): Promise<PagedWraps> {
  const key = `${url}|${pk}`;
  const walk: PlaneWalk = { readAt: from?.readAt ?? nowSecs(), until: from?.until ?? Infinity, pages: from?.pages ?? 0, ids: new Set(from?.ids) };
  const generation = planeGeneration;
  const fresh = await pagePlane(nostr, url, pk, undefined, from, async (page, until, pages) => {
    for (const e of page) walk.ids.add(e.id);
    if (until === undefined || generation !== planeGeneration) return;
    walk.until = until;
    walk.pages = pages;
    planeWalks.set(key, walk);
    await storeWalk(key, walk, page, plane, me);
  });
  planeWalks.delete(key);
  return fresh;
}

/** Open a walk's newest page (the round would anyway) and store its openings, then the walk. */
async function storeWalk(key: string, walk: PlaneWalk, page: NostrEvent[], plane: GroupKey, me: string): Promise<void> {
  if (page.length > 0) await openPlaneWraps(page.map((wrap) => ({ wrap, at: { plane } })), me).catch(() => undefined);
  const pk = planeOf(key);
  const hits: Array<{ id: string; hit: NonNullable<ReturnType<typeof openedPlaneWraps.get>> }> = [];
  for (const id of walk.ids) {
    const hit = openedPlaneWraps.get(id);
    // A wrap held without its opening (its id isn't its hash) leaves the walk unstorable.
    if (!hit || hit.pk !== pk || hit.for !== me) return;
    hits.push({ id, hit });
  }
  const kv = getArmadaDB().kv;
  for (const { id, hit } of hits) {
    if (hit.stored) continue;
    hit.stored = true;
    void kv.set(`${PLANE_WRAP_KV}${me}:${pk}:${id}`, storedOpening(hit)).catch(() => void (hit.stored = false));
  }
  const record: PersistedRead = { f: 0, r: walk.readAt, ids: hits.map(({ id }) => id.slice(0, ID_PREFIX)).sort().join(""), u: walk.until, p: walk.pages };
  void kv.set(`${PLANE_READ_KV}${me}:${pk}:${key.slice(0, key.lastIndexOf("|"))}`, record).catch(() => undefined);
}

/** New wraps paged off one relay, and the {@link PlaneRead} floor they reach. */
interface PagedWraps {
  wraps: Map<string, NostrEvent>;
  floor: number;
}

/**
 * {@link readPlaneNow}'s pages off one relay, from `since` when given; a walk goes on
 * from `from` (its next page's `until`, pages read, and wraps held), and `onPage` hears
 * each page's new wraps with where the walk stands after it (`until` undefined: the end).
 */
async function pagePlane(
  nostr: NPool,
  url: string,
  pk: string,
  since: number | undefined,
  from?: { until: number; pages: number; ids: ReadonlySet<string> },
  onPage?: (page: NostrEvent[], until: number | undefined, pages: number) => Promise<void>,
): Promise<PagedWraps> {
  const key = `${url}|${pk}`;
  const never = new AbortController().signal;
  const ask = (bounds: { limit: number; until?: number; since?: number }) =>
    queryRelayStrict(nostr, url, { kinds: [KIND_WRAP], authors: [pk], ...(since !== undefined ? { since } : {}), ...bounds }, never);
  const fresh = new Map<string, NostrEvent>();
  const seen = new Set(from?.ids);
  const take = (got: NostrEvent[]) => {
    const added: NostrEvent[] = [];
    for (const e of got) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      fresh.set(e.id, e);
      added.push(e);
    }
    // A member's key sits on the first page of a flooded plane: hand it on now, not after the walk.
    if (added.length > 0) for (const l of planePageListeners.get(key) ?? []) l(added);
    return added;
  };

  let until = from && Number.isFinite(from.until) ? from.until : undefined;
  let ended = false;
  for (let page = from?.pages ?? 0; page < ACCESS_PAGES; page++) {
    const got = await ask({ limit: ACCESS_PAGE, ...(until !== undefined ? { until } : {}) });
    const added = take(got);
    if (got.length < ACCESS_PAGE) {
      await onPage?.(added, undefined, page + 1);
      ended = true;
      break;
    }
    if (added.length === 0 && until !== undefined) {
      const wall = take(await ask({ limit: ACCESS_WALL, since: Math.max(until, since ?? 0), until }));
      until -= 1;
      await onPage?.(wall, until, page + 1);
      continue;
    }
    until = Math.min(...got.map((e) => e.created_at));
    await onPage?.(added, until, page + 1);
  }
  return { wraps: fresh, floor: ended || until === undefined ? 0 : until + 1 };
}

/**
 * A member's read of one plane off one relay: newest first in growing pages, each through
 * a shared slot ({@link partialSlot}) and taken before the next is asked for, ending once
 * `wanted` says nothing on the plane is owed. Joins a whole read already under way; only
 * a walk that reached the plane's end is recorded as a read of it.
 */
function readPlaneWanted(
  nostr: NPool,
  url: string,
  pk: string,
  rank: number,
  onPage: ((wraps: NostrEvent[]) => Promise<void>) | undefined,
  wanted: () => boolean,
  me: string | undefined,
  plane?: GroupKey,
): Promise<HeldWrap[]> {
  const key = `${url}|${pk}`;
  const before = memberWalksInFlight.get(key);
  const run = (before ? before.then(() => undefined, () => undefined) : Promise.resolve()).then(() =>
    walkPlaneWanted(nostr, url, pk, rank, onPage, wanted, me, plane),
  );
  memberWalksInFlight.set(key, run);
  void run.then(() => undefined, () => undefined).then(() => {
    if (memberWalksInFlight.get(key) === run) memberWalksInFlight.delete(key);
  });
  return run;
}

async function walkPlaneWanted(
  nostr: NPool,
  url: string,
  pk: string,
  rank: number,
  onPage: ((wraps: NostrEvent[]) => Promise<void>) | undefined,
  wanted: () => boolean,
  me: string | undefined,
  plane?: GroupKey,
): Promise<HeldWrap[]> {
  const key = `${url}|${pk}`;
  if (planeReadsInFlight.has(key)) return readPlaneFrom(nostr, url, pk, me, onPage && ((w) => void onPage(w)), plane);
  const now = Date.now();
  const delta = deltaOf(key, now, me);
  // A walk this session stopped short goes on, while what it holds is still served from the memo.
  const prior = delta ? undefined : memberWalks.get(key);
  let held = prior && [...prior.ids].every((id) => slimOpening({ id, pubkey: pk, slim: true }, me) !== undefined) ? prior : undefined;
  const since = delta ? delta.readAt - ACCESS_OVERLAP_SECS : undefined;
  const startAt = nowSecs();
  const never = new AbortController().signal;
  const fresh = new Map<string, NostrEvent>();
  // The open Channel's plane takes no slot: it is what is on screen, one page a relay at a time.
  const hot = isHotAuthor(pk, 0);
  const { race, runner } = joinRace(pk, url, held?.depth ?? 0);
  // A walk from before a logout's purge leaves nothing for the next account's to go on from.
  const generation = planeGeneration;
  const moved = (heard: boolean) => {
    runner.movedAt = Date.now();
    runner.heard = heard;
  };
  /** One ask through a slot, its page taken before the slot is let go. */
  const page = async (depth: number, bounds: { limit: number; until?: number; since?: number }, probe = false) => {
    if (probe) Object.assign(runner, { asking: true, queued: true, heard: false, movedAt: Date.now() });
    else await raceTurn(pk, race, url, rank, runner.walked, wanted);
    if (!hot) await afterHotWalks();
    const release = hot ? () => undefined : await partialSlot(depth, rank);
    const letGo = setTimeout(release, partialSlotHoldMs);
    runner.queued = false;
    moved(false);
    try {
      if (!wanted()) return undefined;
      const got = await queryRelayStrict(nostr, url, { kinds: [KIND_WRAP], authors: [pk], ...(since !== undefined ? { since } : {}), ...bounds }, never, () => moved(true));
      const added = got.filter((e) => !fresh.has(e.id) && !held?.ids.has(e.id));
      for (const e of added) fresh.set(e.id, e);
      if (added.length > 0) await onPage?.(added);
      return { got, added: added.length };
    } finally {
      clearTimeout(letGo);
      release();
      moved(true);
    }
  };
  if (hot) hotWalks++;
  try {
    // The top a walk this read keeps holds everything down from: this read's start once what
    // arrived above the walk it goes on from has been read whole.
    let heldFrom = held?.readAt ?? startAt;
    // Set when what arrived above is itself as deep as a walk goes: that is this read's walk.
    let flooded: number | undefined;
    if (held) {
      // What arrived since the walk began (and the hour before, for skew), read down to that
      // floor so nothing in it is passed over; then the walk goes on below where it stopped.
      const floor = held.readAt - ACCESS_OVERLAP_SECS;
      let top: number | undefined;
      for (let read = 0; ; read += KEY_READ_HOT_LIMIT) {
        if (read >= PARTIAL_DEPTH) {
          held = undefined;
          flooded = top;
          break;
        }
        const r = await page(0, { limit: KEY_READ_HOT_LIMIT, since: floor, ...(top !== undefined ? { until: top } : {}) });
        if (!r) break;
        if (r.got.length < KEY_READ_HOT_LIMIT) {
          heldFrom = startAt;
          break;
        }
        const oldest = Math.min(...r.got.map((e) => e.created_at));
        // One second fuller than a page: take it whole, then step past it.
        if (oldest === top && !(await page(0, { limit: ACCESS_WALL, since: Math.max(oldest, floor), until: oldest }))) break;
        top = oldest === top ? oldest - 1 : oldest;
      }
    }
    const walk = held;
    const walkAt = walk?.readAt ?? startAt;
    let until = walk?.until ?? flooded;
    let depth = walk?.depth ?? 0;
    let covered = walk?.covered ?? (flooded !== undefined ? PARTIAL_DEPTH : 0);
    let ended = false;
    runner.walked = depth;
    /** What this walk holds, for the next read to go on from. */
    const keep = () => {
      raceWalked(pk, race, runner, depth);
      if (generation === planeGeneration) memberWalks.set(key, { readAt: walk ? heldFrom : startAt, until, depth, covered, ids: new Set([...(walk?.ids ?? []), ...fresh.keys()]) });
    };
    while (covered < PARTIAL_DEPTH) {
      // The open Channel's pages stay small enough to be hot (`hotAuthors.ts`), however deep.
      const limit = hot ? Math.min(partialPageSize(depth), KEY_READ_HOT_LIMIT) : partialPageSize(depth);
      const r = await page(depth, { limit, ...(until !== undefined ? { until } : {}) }, depth === 0 && !walk);
      if (!r) break;
      if (depth === 0 && !walk) runner.newest = Math.max(0, ...r.got.map((e) => e.created_at));
      covered += limit;
      if (r.got.length < limit) {
        ended = true;
        break;
      }
      if (r.added === 0 && until !== undefined) {
        if (!(await page(depth, { limit: ACCESS_WALL, since: Math.max(until, since ?? 0), until }))) break;
        until -= 1;
        depth++;
        keep();
        continue;
      }
      until = Math.min(...r.got.map((e) => e.created_at));
      depth++;
      keep();
    }
    const walked = walk ? [...walk.ids].filter((id) => !fresh.has(id)).map((id): HeldWrap => ({ id, pubkey: pk, slim: true })) : [];
    if (ended && generation === planeGeneration) {
      memberWalks.delete(key);
      // A walk gone on from an earlier read holds what that read took, whole since it began.
      const base = walk ? { fullAt: walkAt * 1000, readAt: walkAt, wraps: new Map(walked.map((w) => [w.id, w])), floor: 0 } : delta;
      const whole = [...recordPlaneRead(key, base, fresh, now, startAt, me).values()];
      if (me && plane) void settlePlaneRead(key, plane, me);
      return whole;
    }
    if (!delta) keep();
    return [...(delta?.wraps.values() ?? []), ...walked, ...[...fresh.values()].filter((e) => !delta?.wraps.has(e.id))];
  } finally {
    if (hot) hotWalkEnded();
    leaveRace(pk, race, url);
  }
}

/**
 * The openings `me` already holds of `pks`' planes: each one a read of them off `relays`
 * names, this session's or a stored one's (a whole read, a walk cut short, a member's walk).
 */
function heldOpenings(relays: readonly string[], pks: Iterable<string>, me: string): Array<{ pk: string; opened: OpenedEvent }> {
  const out: Array<{ pk: string; opened: OpenedEvent }> = [];
  for (const pk of pks) {
    const ids = new Set<string>();
    for (const url of relays) {
      const key = `${url}|${pk}`;
      for (const id of planeReads.get(key)?.wraps.keys() ?? []) ids.add(id);
      for (const id of planeWalks.get(key)?.ids ?? []) ids.add(id);
      for (const id of memberWalks.get(key)?.ids ?? []) ids.add(id);
    }
    for (const id of ids) {
      const opened = slimOpening({ id, pubkey: pk, slim: true }, me);
      if (opened) out.push({ pk, opened });
    }
  }
  return out;
}

/**
 * Which past epochs of a Channel `me` has already handed whom, by what this device holds of
 * its access plane, stored reads included. Only `me`'s own: anyone holding the root can post
 * one naming a member, which must not keep that member from being sent theirs.
 */
export async function historySentBy(community: Community, channelIdHex: string, me: string): Promise<(epoch: bigint, member: string) => boolean> {
  const { pk } = accessPlane(community, hex32(channelIdHex));
  const release = holdPlanes([pk]);
  try {
    await hydratePlanes(me, [pk]);
    const sent = new Set<string>();
    for (const { opened } of heldOpenings(community.relays, [pk], me)) {
      if (opened.author !== me) continue;
      for (const b of parseHistoryDelivery(opened, channelIdHex)?.blobs ?? []) sent.add(b.locator.toLowerCase());
    }
    return (epoch, member) => sent.has(historyLocator(me, member, channelIdHex, epoch));
  } finally {
    release();
  }
}

/**
 * How a plane is read off a relay that reconciles (NIP-77), `early-hold` unless a device's
 * `armada:planeSync` names another (the release gate's `--base-sync`/`--head-sync`): `walk` never
 * asks; `vector` syncs what the relay holds that this device lacks and then adopts it, as
 * Vector's store does; `early` syncs newest first, adopting each batch as it lands, and stops a
 * member's read once nothing it owes is left; `early-hold` as `early`, other planes holding off
 * for as long as the open Channel's sync runs rather than a batch at a time.
 */
export type PlaneSyncMode = "walk" | "vector" | "early" | "early-hold";

export function planeSyncMode(): PlaneSyncMode {
  try {
    const mode = globalThis.localStorage?.getItem("armada:planeSync");
    return mode === "walk" || mode === "vector" || mode === "early" ? mode : "early-hold";
  } catch {
    return "early-hold";
  }
}

/**
 * Relays whose reconciliation failed, read by pages until `until`: a refusal is often a rate
 * limit, so one is asked again after {@link NEG_RETRY_MS}, doubling to {@link NEG_RETRY_MAX_MS}.
 */
const unreconciling = new Map<string, { until: number; wait: number }>();
const NEG_RETRY_MS = 5 * 60_000;
const NEG_RETRY_MAX_MS = 60 * 60_000;
/** After no answer or a lost connection, which says nothing of NIP-77; doubling too, for a relay that never answers. */
const NEG_BLIP_MS = 30_000;

/** How long a relay that failed to reconcile is left alone, `prior` being its last rest with no success since. */
function negRest(reason: string, prior: number | undefined): number {
  if (/disabled|unknown|unsupported|not supported|unrecogni[sz]ed/i.test(reason)) return NEG_RETRY_MAX_MS;
  if (prior !== undefined) return Math.min(prior * 2, NEG_RETRY_MAX_MS);
  return /no answer|didn't open|connection lost/i.test(reason) ? NEG_BLIP_MS : NEG_RETRY_MS;
}
/** A reconciliation refused for a rate limit is asked again this much later, once. */
const NEG_RATE_RETRY_MS = 2_000;
/** Reconciliations one relay is asked for at once: relays cap a connection's open sessions, refusing the rest. */
const NEG_AT_ONCE = 2;
const negSlots = new Map<string, { running: number; waiting: Array<() => void> }>();

/** A turn to reconcile with `url`; the open Channel's plane goes first. Settles with its release. */
async function negSlot(url: string, hot: boolean): Promise<() => void> {
  let slots = negSlots.get(url);
  if (!slots) negSlots.set(url, (slots = { running: 0, waiting: [] }));
  const { waiting } = slots;
  if (slots.running >= NEG_AT_ONCE) await new Promise<void>((go) => void (hot ? waiting.unshift(go) : waiting.push(go)));
  else slots.running++;
  return () => {
    const next = waiting.shift();
    if (next) next();
    else if (--slots.running === 0) negSlots.delete(url);
  };
}

/** A batch of a plane's wraps one relay is fetching by id. */
interface PlaneClaim {
  got: Promise<Map<string, NostrEvent>>;
  settled: boolean;
  /**
   * Its relay refused the batch or dropped: its wraps are any relay's to take at once. A
   * member's probe is the newest few, where its key is; left claimed, every other relay
   * read the rest of the plane before coming back for them.
   */
  failed: boolean;
  /**
   * Let go of: none of it in while its relay's socket was silent past {@link WALK_FIRST_MS},
   * a stalled socket (one answering others ahead of it is queued, not stalled). Until it
   * settles, its wraps are any relay's to take.
   */
  released: boolean;
  /** Settles once released. */
  letGo: Promise<void>;
}
/** A member's sync of a plane off one relay: the probe rounds it has finished, and when it began. */
interface ProbeStep {
  url: string;
  done: number;
  since: number;
}
/**
 * The syncs of a plane under way across its relays: the batch fetching each wrap, kept while
 * any sync runs, so a relay naming one another fetched or is fetching takes it from there;
 * the batches still being adopted, which an `early` sync's next fetch waits on; the batches
 * under way, each with the round it was taken in and settled once adopted or let go of; and
 * each member sync's probe rounds, from before it reconciles, so those go in step across relays.
 */
interface PlaneSyncPass {
  claims: Map<string, PlaneClaim>;
  adopting: Set<Promise<void>>;
  taking: Map<Promise<void>, number>;
  steps: Set<ProbeStep>;
  syncing: number;
}
const planeFetches = new Map<string, PlaneSyncPass>();
/** The longest one round waits for the other relays' probes, however busy their sockets. */
const IN_STEP_MAX_MS = 20_000;
const IN_STEP_POLL_MS = 200;

/**
 * Until every other relay's member sync of the plane has finished `round` probe rounds, or its
 * socket has been quiet past {@link WALK_FIRST_MS}. A relay that missed the newest deliveries
 * answers its probes with junk, and going on alone it pages the plane's flood while the key is
 * still on its way from a slower relay.
 */
async function inStep(pass: PlaneSyncPass, self: ProbeStep, round: number): Promise<void> {
  const until = Date.now() + IN_STEP_MAX_MS;
  for (;;) {
    const now = Date.now();
    if (now >= until) return;
    const behind = [...pass.steps].some((s) => s !== self && s.done < round && now - Math.max(s.since, relayFrameAt(s.url)) < WALK_FIRST_MS);
    if (!behind) return;
    await new Promise((r) => setTimeout(r, IN_STEP_POLL_MS));
  }
}
/** The most one pass fetches of a plane, newest first (Vector `BUDGET`, which reads by pages past it). */
const SYNC_BUDGET = 16_000;
/** Wraps one fetch by id asks for (Vector `FETCH_BATCH`); the open Channel's stay hot. */
const SYNC_FETCH_BATCH = 200;

/**
 * This device's copy of `pk`'s plane: every wrap a read of it holds, with when it was posted. A
 * held slim wrap whose opening, and with it its time, is gone is left out, for the relay to name.
 */
function deviceCopy(pk: string, me: string | undefined): Map<string, { at: number; wrap: HeldWrap }> {
  const out = new Map<string, { at: number; wrap: HeldWrap }>();
  const add = (id: string, wrap?: HeldWrap) => {
    if (out.has(id)) return;
    if (wrap && !isSlim(wrap)) return void out.set(id, { at: wrap.created_at, wrap });
    const hit = openedPlaneWraps.get(id);
    if (!hit || hit.pk !== pk || !servesFor(hit, me)) return;
    const at = hit.at ?? hit.opened?.createdAt;
    if (at !== undefined) out.set(id, { at, wrap: { id, pubkey: pk, slim: true } });
  };
  for (const [key, read] of planeReads) if (planeOf(key) === pk) for (const [id, wrap] of read.wraps) add(id, wrap);
  for (const [key, walk] of planeWalks) if (planeOf(key) === pk) for (const id of walk.ids) add(id);
  for (const [key, walk] of memberWalks) if (planeOf(key) === pk) for (const id of walk.ids) add(id);
  return out;
}

/**
 * `pk`'s plane off `url` by NIP-77 (Vector `sync_plane`): what the relay holds that this device
 * lacks, fetched by id newest first, each wrap once across relays. `undefined` when the relay
 * can't reconcile: the caller reads it by pages. What it named and didn't hand over, or a pass
 * had no room for, is the read's floor ({@link PlaneRead}).
 */
async function syncPlaneFrom(
  nostr: NPool,
  url: string,
  pk: string,
  me: string | undefined,
  mode: Exclude<PlaneSyncMode, "walk">,
  onPage: ((wraps: NostrEvent[]) => Promise<void>) | undefined,
  wanted?: () => boolean,
  plane?: GroupKey,
): Promise<HeldWrap[] | undefined> {
  let pass = planeFetches.get(pk);
  if (!pass) planeFetches.set(pk, (pass = { claims: new Map(), adopting: new Set(), taking: new Map(), steps: new Set(), syncing: 0 }));
  const step: ProbeStep = { url, done: 0, since: Date.now() };
  pass.syncing++;
  if (wanted) pass.steps.add(step);
  try {
    return await syncPlaneIn(pass, step, nostr, url, pk, me, mode, onPage, wanted, plane);
  } finally {
    pass.steps.delete(step);
    // The pass outlives this relay's fetches until its read is recorded: a relay reconciling
    // between the two would find neither, and fetch it all again.
    if (--pass.syncing === 0 && planeFetches.get(pk) === pass) planeFetches.delete(pk);
  }
}

async function syncPlaneIn(
  pass: PlaneSyncPass,
  step: ProbeStep,
  nostr: NPool,
  url: string,
  pk: string,
  me: string | undefined,
  mode: Exclude<PlaneSyncMode, "walk">,
  onPage: ((wraps: NostrEvent[]) => Promise<void>) | undefined,
  wanted?: () => boolean,
  plane?: GroupKey,
): Promise<HeldWrap[] | undefined> {
  const relay = nostr.relay(url) as { negentropy?: (filter: NostrFilter, items: Iterable<{ id: string; at: number }>, opts?: { idleMs?: number }) => Promise<{ need: string[]; have: string[] }> };
  const resting = () => {
    const r = unreconciling.get(url);
    return r !== undefined && Date.now() < r.until;
  };
  if (resting() || typeof relay.negentropy !== "function") return undefined;
  // Its stored NIP-11 document says, once loaded; without one it is asked, and the document kept for next time.
  await relayInfoCache.ready();
  if (relayListsNip(url, 77) === false) return undefined;
  const release = await negSlot(url, isHotAuthor(pk, 0));
  // One that waited may find the relay has refused since.
  if (resting()) {
    release();
    return undefined;
  }
  const refused = unreconciling.get(url);
  const key = `${url}|${pk}`;
  const now = Date.now();
  const startAt = nowSecs();
  const generation = planeGeneration;
  const copy = deviceCopy(pk, me);
  // As a walk asks nothing of a plane nothing is owed on, nor is one reconciled.
  if (wanted && !wanted()) {
    release();
    return [...copy.values()].map((c) => c.wrap);
  }
  const reconcile = relay.negentropy.bind(relay, { kinds: [KIND_WRAP], authors: [pk] }, [...copy].map(([id, { at }]) => ({ id, at })), { idleMs: PLANE_PAGE_TIMEOUT_MS });
  let diff: { need: string[]; have: string[] };
  try {
    // A relay gating wraps by author challenges as it refuses (relay.dreamith.to): asked again
    // once the plane's AUTH is acked, as NRelay1 re-sends a refused REQ. A rate limit passes.
    diff = await reconcile().catch(async (err: unknown) => {
      const reason = err instanceof Error ? err.message : String(err);
      if (/\bauth-required:/i.test(reason)) await whenAuthSettled(url, () => [{ pk }]);
      else if (/\brate-limited:|too many/i.test(reason)) await new Promise((r) => setTimeout(r, NEG_RATE_RETRY_MS));
      else throw err;
      return reconcile();
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const wait = negRest(reason, refused?.wait);
    unreconciling.set(url, { until: Date.now() + wait, wait });
    logSync("access", `${url}: no NIP-77 (${reason}); planes read by pages for ${Math.round(wait / 1000)} s`);
    if (relayListsNip(url, 77) === undefined) void fetchRelayInfoDoc(url).catch(() => undefined);
    return undefined;
  } finally {
    release();
  }
  unreconciling.delete(url);
  // One this device holds under another time is the relay's too: only the times disagree. So is
  // one another relay's sync read since `copy` was taken, which isn't fetched again.
  const held = deviceCopy(pk, me);
  const named = new Set(diff.need);
  const lacked = diff.need.filter((id) => !copy.has(id) && !held.has(id)).reverse();
  // The newest first; the next read goes on from what this one holds.
  const need = lacked.slice(0, SYNC_BUDGET);
  const { claims, adopting, taking } = pass;
  // As a walk does: the open Channel's plane goes first, the others yield to it a batch at a time.
  const hot = isHotAuthor(pk, 0);
  let holding = hot;
  if (holding) hotWalks++;
  const batch = hot ? KEY_READ_HOT_LIMIT : SYNC_FETCH_BATCH;
  const early = mode === "early" || mode === "early-hold";
  const fresh = new Map<string, NostrEvent>();
  /** What this relay named that another's batch is fetching, newest first. */
  const elsewhere = new Set<string>();
  const free = (id: string) => {
    const claim = claims.get(id);
    return !claim || claim.failed || (claim.released && !claim.settled);
  };
  const never = new AbortController().signal;
  let stopped = false;
  try {
    // A member's first batches are a walk's probe pages, where its key usually is: each relay's
    // own newest few, then more, in step across relays (a relay missing the newest deliveries
    // may answer first, and one relay probing for all would probe its junk).
    let round = 0;
    for (let i = 0; ; ) {
      if (!hot) await afterHotWalks(mode === "early-hold" ? Infinity : HOT_WALK_YIELD_MS);
      if (early) {
        if (wanted && round > 0) await inStep(pass, step, Math.min(round, PARTIAL_PAGE_SIZES.length));
        // A batch being adopted may hold what is owed, as may a probe page of an earlier
        // round any relay has under way: no more is fetched until they are in.
        for (;;) {
          const earlier = round < PARTIAL_PAGE_SIZES.length ? [...taking].flatMap(([done, r]) => (r < round ? [done] : [])) : [];
          if (adopting.size === 0 && earlier.length === 0) break;
          await Promise.all([...adopting, ...earlier]);
        }
        if (wanted && !wanted()) {
          stopped = true;
          break;
        }
      }
      const size = early && round < PARTIAL_PAGE_SIZES.length ? PARTIAL_PAGE_SIZES[round] : batch;
      const mine: string[] = [];
      // What another relay let go of is newer than where this one has got to: it goes first.
      for (const id of elsewhere) {
        if (mine.length >= size) break;
        if (free(id)) {
          elsewhere.delete(id);
          mine.push(id);
        }
      }
      for (; i < need.length && mine.length < size; i++) {
        if (free(need[i])) mine.push(need[i]);
        else elsewhere.add(need[i]);
      }
      if (mine.length === 0) {
        // The rest is other relays' to fetch: done once each has, or on one let go of, or
        // (a member's) once nothing is owed.
        const open = new Set([...elsewhere].map((id) => claims.get(id)!).filter((c) => !c.settled && !c.released));
        if (open.size === 0) break;
        await Promise.race([
          Promise.all([...open].map((c) => c.got.catch(() => undefined))),
          ...[...open].map((c) => c.letGo),
          ...(early ? [new Promise((r) => setTimeout(r, 1_000))] : []),
        ]);
        continue;
      }
      let settle!: () => void;
      const took = new Promise<void>((done) => (settle = done));
      taking.set(took, round++);
      let release!: () => void;
      let heard = false;
      const claim: PlaneClaim = {
        got: queryRelayStrict(nostr, url, { kinds: [KIND_WRAP], authors: [pk], ids: mine, limit: mine.length }, never, () => void (heard = true))
          .then((events) => new Map(events.filter((e) => e.pubkey === pk).map((e) => [e.id, e]))),
        settled: false,
        failed: false,
        released: false,
        letGo: new Promise<void>((done) => (release = done)),
      };
      void claim.got.then(() => void (claim.settled = true), () => void (claim.settled = claim.failed = true));
      for (const id of mine) claims.set(id, claim);
      const asked = Date.now();
      const stalled = () => {
        if (heard || claim.settled) return;
        const quiet = Date.now() - Math.max(asked, relayFrameAt(url));
        if (quiet < WALK_FIRST_MS) return void (stall = setTimeout(stalled, WALK_FIRST_MS - quiet));
        claim.released = true;
        release();
        taking.delete(took);
        settle();
        // Waiting out a stalled socket holds no bandwidth: the other planes go on.
        if (holding) {
          holding = false;
          hotWalkEnded();
        }
      };
      let stall = setTimeout(stalled, WALK_FIRST_MS);
      try {
        const page = await claim.got;
        const added = mine.flatMap((id) => {
          const e = page.get(id);
          if (e) fresh.set(id, e);
          return e ? [e] : [];
        });
        if (early && added.length > 0 && onPage) {
          const adoption = onPage(added).catch(() => undefined);
          adopting.add(adoption);
          await adoption;
          adopting.delete(adoption);
        }
      } finally {
        clearTimeout(stall);
        taking.delete(took);
        settle();
        step.done = round;
      }
    }
    step.done = Infinity;
    if (!stopped) {
      // What another relay fetched for this one is this relay's too; one it failed to is asked here.
      const missed: string[] = [];
      for (const id of elsewhere) {
        const e = await claims.get(id)!.got.then((m) => m.get(id), () => undefined);
        if (e) fresh.set(id, e);
        else missed.push(id);
      }
      if (missed.length > 0) for (const e of await queryRelayStrict(nostr, url, { kinds: [KIND_WRAP], authors: [pk], ids: missed, limit: missed.length }, never)) if (e.pubkey === pk) fresh.set(e.id, e);
      // A relay may answer fewer ids than it was asked: the rest are asked for while any come.
      for (let absent = need.filter((id) => !fresh.has(id)); absent.length > 0; ) {
        const before = absent.length;
        for (let i = 0; i < before; i += batch) {
          if (!hot) await afterHotWalks();
          const ids = absent.slice(i, i + batch);
          const got = (await queryRelayStrict(nostr, url, { kinds: [KIND_WRAP], authors: [pk], ids, limit: ids.length }, never)).filter((e) => e.pubkey === pk && !fresh.has(e.id));
          for (const e of got) fresh.set(e.id, e);
          if (early && got.length > 0) await onPage?.(got).catch(() => undefined);
        }
        absent = absent.filter((id) => !fresh.has(id));
        if (absent.length === before) break;
      }
    }
  } finally {
    if (holding) hotWalkEnded();
  }
  if (mode === "vector" && fresh.size > 0) await onPage?.([...fresh.values()]);
  logSync("access", `${url} ${pk.slice(0, 8)}: reconciled, ${need.length} named, ${fresh.size} taken${stopped ? ", stopped with nothing owed" : ""}`);
  if (generation !== planeGeneration) return [...fresh.values()];
  if (stopped) {
    // Cut short with nothing owed: what it holds is the next pass's copy, still to be gone on from.
    memberWalks.set(key, { readAt: startAt, until: undefined, depth: 0, covered: 0, ids: new Set([...copy.keys(), ...fresh.keys()]) });
    return [...[...copy.values()].map((c) => c.wrap), ...fresh.values()];
  }
  // The relay's set: what this device held that it holds too, what it named that another
  // relay's read held, and what it handed over.
  const wraps = new Map<string, HeldWrap>();
  const lacks = new Set(diff.have);
  for (const [id, { wrap }] of copy) if (!lacks.has(id) || named.has(id)) wraps.set(id, wrap);
  for (const id of named) {
    const other = held.get(id);
    if (other && !wraps.has(id) && !fresh.has(id)) wraps.set(id, other.wrap);
  }
  memberWalks.delete(key);
  // Named newest first, so the newest one missing is no newer than the last in hand before it.
  let floor = 0;
  let last = startAt;
  for (const id of lacked) {
    const e = fresh.get(id);
    if (!e) {
      floor = last + 1;
      break;
    }
    last = Math.min(last, e.created_at);
  }
  const whole = [...recordPlaneRead(key, { fullAt: now, readAt: startAt, wraps, floor: 0 }, fresh, now, startAt, me, floor).values()];
  // Stored as it ends, as a read by pages is, not when its round does.
  if (me && plane) void settlePlaneRead(key, plane, me);
  return whole;
}

/** `pks` off one relay, a few at a time; throws if any plane went unread. */
async function readPlanesFrom(
  nostr: NPool,
  url: string,
  pks: string[],
  signal: AbortSignal,
  onPage: ((wraps: NostrEvent[]) => Promise<void>) | undefined,
  collect: { rank: number; wanted: (pk: string) => boolean } | undefined,
  me: string | undefined,
  planeFor?: (pk: string) => GroupKey | undefined,
): Promise<HeldWrap[]> {
  const out: HeldWrap[] = [];
  const mode = planeSyncMode();
  if (collect) {
    // A member's collection: every plane at once, each page through the shared slots and
    // skipped once any relay has handed over what the plane owed.
    await Promise.all(
      pks.map(async (pk) => {
        if (signal.aborted) throw signal.reason;
        const wanted = () => !signal.aborted && collect.wanted(pk);
        const synced = mode === "walk" ? undefined : await syncPlaneFrom(nostr, url, pk, me, mode, onPage, wanted, planeFor?.(pk));
        out.push(...(synced ?? (await readPlaneWanted(nostr, url, pk, collect.rank, onPage, wanted, me, planeFor?.(pk)))));
      }),
    );
    return out;
  }
  const queue = [...pks];
  const worker = async () => {
    for (let pk = queue.shift(); pk !== undefined; pk = queue.shift()) {
      if (signal.aborted) throw signal.reason;
      // The duties judge absence, so a synced read is whole whatever the mode.
      const synced = mode === "walk" ? undefined : await syncPlaneFrom(nostr, url, pk, me, "vector", onPage, undefined, planeFor?.(pk));
      out.push(...(synced ?? (await readPlaneFrom(nostr, url, pk, me, onPage && ((w) => void onPage(w)), planeFor?.(pk)))));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PLANES_AT_ONCE, queue.length) }, worker));
  return out;
}

/**
 * An opened access-plane wrap. `deep` when more of its plane's wraps are newer than a
 * member's walk passes ({@link MEMBER_WALK_REACH}): a device that never read it can't find it.
 */
export interface PlaneOpened {
  channelIdHex: string;
  opened: OpenedEvent;
  deep?: true;
  /**
   * Set when no relay's read of the plane reached its end: the second the reads are complete
   * down to. A delivery older than it may exist unseen.
   */
  floor?: number;
}

/** {@link PlaneOpened}'s `floor` of a plane across its relays' reads; 0 when one read it all. */
function planeFloor(relays: readonly string[], pk: string): number {
  const reads = relays.flatMap((url) => planeReads.get(`${url}|${pk}`) ?? []);
  const cut = reads.filter((r) => r.floor > 0);
  const most = Math.max(0, ...cut.map((r) => r.wraps.size));
  // A relay that holds little of the plane reaches its end too, which says nothing of the rest.
  if (cut.length === 0 || reads.some((r) => r.floor === 0 && r.wraps.size >= most)) return 0;
  return Math.max(...cut.map((r) => r.floor));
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
  opts?: ReadAccessPlanesOpts,
): Promise<PlaneOpened[]> {
  const release = holdPlanes(channelIds.map((id) => accessPlane(community, hex32(id)).pk));
  try {
    return await readPlanesHeld(nostr, community, channelIds, signal, opts);
  } finally {
    release();
  }
}

interface ReadAccessPlanesOpts {
  partial?: boolean;
  /** Awaited when it returns a promise, before a `wanted` read asks for the next page. */
  onOpened?: (opened: Array<{ channelIdHex: string; opened: OpenedEvent }>) => unknown;
  /**
   * With `partial`: whether anything on this Channel's plane is still owed. Planes are
   * then read a page at a time, the first relay first, and left once nothing is.
   */
  wanted?: (channelIdHex: string) => boolean;
  /**
   * The account reading: openings are held compacted for it ({@link compactDeliveryFor}),
   * with only its own ciphertext. Without one they are held whole.
   */
  me?: string;
}

/** {@link readAccessPlanes}, its planes' openings held for it. */
async function readPlanesHeld(
  nostr: NPool,
  community: Community,
  channelIds: readonly string[],
  signal: AbortSignal,
  opts?: ReadAccessPlanesOpts,
): Promise<PlaneOpened[]> {
  const planes = new Map(channelIds.map((id) => [accessPlane(community, hex32(id)).pk, { id, plane: accessPlane(community, hex32(id)) }]));
  const groups = [...planes.values()].map((p) => p.plane);
  if (opts?.me) await hydratePlanes(opts.me, [...planes.keys()]);
  // On an auth-gating relay a plane is read AS the plane key (Vector `fetch_plane`).
  registerStreamKeys(groups, community.relays);
  const onOpened = opts?.onOpened;
  const me = opts?.me;
  const onPage = onOpened
    ? (wraps: NostrEvent[]): Promise<void> => {
        const listed = wraps.flatMap((wrap) => {
          const at = planes.get(wrap.pubkey);
          return at ? [{ wrap, at }] : [];
        });
        return openPlaneWraps(listed, me).then(async (opened) => {
          const out = listed.flatMap(({ at }, i) => {
            const o = opened[i];
            return o ? [{ channelIdHex: at.id, opened: { ...o } }] : [];
          });
          if (out.length > 0) await onOpened(out);
        }).catch(() => undefined);
      }
    : undefined;
  // What this account already holds of the planes goes to `onOpened` before any relay is
  // asked: a key delivered in an earlier session, or passed by a walk that stopped short,
  // is on disk, while a relay's read of what is new can wait minutes on a busy connection.
  if (onOpened && me) {
    const held = heldOpenings(community.relays, planes.keys(), me).map(({ pk, opened }) => ({ channelIdHex: planes.get(pk)!.id, opened: { ...opened } }));
    if (held.length > 0) await (async () => onOpened(held))().catch(() => undefined);
  }
  const wanted = opts?.partial ? opts.wanted : undefined;
  const results = await quorum(
    community.relays.map(async (url, rank) => {
      // Held for this relay too: the round may end on a majority with it still reading.
      const release = holdPlanes([...planes.keys()]);
      try {
        await whenAuthSettled(url, () => groups);
        return await readPlanesFrom(nostr, url, [...planes.keys()], signal, onPage, wanted && { rank, wanted: (pk) => wanted(planes.get(pk)!.id) }, me, (pk) => planes.get(pk)?.plane);
      } finally {
        release();
      }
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
  const out: PlaneOpened[] = [];
  const seen = new Set<string>();
  const listed: Array<{ wrap: HeldWrap; at: { id: string; plane: ReturnType<typeof accessPlane> } }> = [];
  for (const wrap of results.flatMap((r) => r ?? [])) {
    if (seen.has(wrap.id)) continue;
    seen.add(wrap.id);
    const at = planes.get(wrap.pubkey);
    if (at) listed.push({ wrap, at });
  }
  // Only wraps not opened before; a flooded plane is thousands, and their seals verify in one batch.
  const openings = listed.map(({ wrap }) => (isSlim(wrap) ? slimOpening(wrap, me) : memoizedOpening(wrap, me)));
  const fresh: Array<{ wrap: NostrEvent; at: { id: string; plane: ReturnType<typeof accessPlane> } }> = [];
  listed.forEach(({ wrap, at }, i) => {
    if (openings[i] !== undefined) return;
    // Checked before the read; the memo dropping one since would leave a delivery unseen,
    // and the duties would read that as unserved.
    if (isSlim(wrap)) throw new Error("an access plane's opening was dropped mid-read");
    fresh.push({ wrap, at });
  });
  const opened = await openPlaneWraps(fresh, me);
  const freshOpenings = new Map<HeldWrap, OpenedEvent | null>();
  fresh.forEach(({ wrap }, i) => freshOpenings.set(wrap, opened[i]));
  const times = new Map<string, number[]>();
  const placed = listed.map(({ wrap, at }, i) => {
    const o = openings[i] ?? freshOpenings.get(wrap);
    // A stored slim wrap kept no time before `at` was kept; a delivery's own is the same second.
    const time = isSlim(wrap) ? (openedPlaneWraps.get(wrap.id)?.at ?? o?.createdAt) : wrap.created_at;
    if (time !== undefined) {
      let ts = times.get(at.id);
      if (!ts) times.set(at.id, (ts = []));
      ts.push(time);
    }
    return { o, time, id: at.id };
  });
  const horizons = new Map([...times].map(([id, ts]) => [id, ts.length >= MEMBER_WALK_REACH ? ts.sort((a, b) => b - a)[MEMBER_WALK_REACH - 1] : undefined]));
  const floors = new Map([...planes].map(([pk, { id }]) => [id, planeFloor(community.relays, pk)]));
  for (const { o, time, id } of placed) {
    if (!o) continue;
    const floor = floors.get(id);
    const horizon = horizons.get(id);
    out.push({ channelIdHex: id, opened: { ...o }, ...(time !== undefined && horizon !== undefined && time < horizon ? { deep: true as const } : {}), ...(floor ? { floor } : {}) });
  }
  slimPlaneReads(me);
  const keys = community.relays.flatMap((url) => [...planes.keys()].map((pk) => `${url}|${pk}`));
  prunePlaneReads(Date.now(), new Set(keys));
  if (me) persistPlaneReads(me, keys);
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

  // Channels whose key this mount has taken, or is writing to the list: no longer wanted.
  const taken = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Adopts what a batch of opened plane deliveries hands this member, read through a ref so a
  // read's per-page callback (built once per read) sees the latest fold.
  const adoptRef = useRef<(batch: ReadonlyArray<{ channelIdHex: string; opened: OpenedEvent }>) => Promise<void>>(async () => {});
  adoptRef.current = async (batch) => {
    const nip44 = user?.signer.nip44;
    if (!community || !folded || !me || !entry || !nip44 || batch.length === 0) return;
    const adopted = new Map<string, { key: Uint8Array; epoch: bigint }>();
    const seen: string[] = [];
    for (const { channelIdHex, opened } of batch) {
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
    if (!mounted.current || adopted.size === 0) return;
    const fresh = [...adopted].filter(([id, k]) => !handled.current.has(`${id}:${k.epoch}`));
    if (fresh.length === 0) return;
    logSync("access", `${community.idHex.slice(0, 8)}: adopting ${fresh.map(([id, k]) => `#${id.slice(0, 8)} e${k.epoch}`).join(", ")}`);
    for (const [id, k] of fresh) {
      handled.current.add(`${id}:${k.epoch}`);
      taken.current.add(id);
    }
    const channels = [...adopted].map(([id, k]) => ({ id, key: bytesToHex(k.key), epoch: Number(k.epoch), name: "" }));
    // Merged at write time, so a key the list gained since `entry` was read survives, and
    // the key a newer epoch replaces stays as a prior.
    await updateList({ type: "refresh-channels", communityId: community.idHex, channels, upsert: true }).catch(() => {
      for (const [id, k] of fresh) {
        handled.current.delete(`${id}:${k.epoch}`);
        taken.current.delete(id);
      }
    });
  };
  // Whether a Channel's key is still owed, read at each page: one lands mid-read.
  const wantedRef = useRef<(channelIdHex: string) => boolean>(() => true);
  wantedRef.current = (channelIdHex) => owed.includes(channelIdHex) && !taken.current.has(channelIdHex);

  const query = useQuery({
    queryKey: ["concord", "channel-access", community?.idHex ?? null, community?.rootEpoch.toString() ?? null, owedKey],
    enabled: Boolean(community && owed.length > 0),
    staleTime: 15_000,
    // Not paused in the background: Vector's member reads every 60 s whatever has focus.
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    // A member's walk: the key held on disk first, then each page's deliveries as they arrive
    // (it is usually the plane's newest), stopped once it is taken.
    queryFn: ({ signal }) =>
      readAccessPlanes(nostr, community!, owed, signal, {
        partial: true,
        me,
        onOpened: (batch) => adoptRef.current(batch),
        wanted: (channelIdHex) => wantedRef.current(channelIdHex),
      }),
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

  // The whole answer again once the read ends, for a delivery its pages handed over before
  // the fold or the list entry could judge it.
  useEffect(() => {
    if (query.data?.length) void adoptRef.current(query.data);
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
    queryFn: ({ signal }) => readAccessPlanes(nostr, community!, reads, signal, { partial: true, me }),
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
    queryFn: ({ signal }) => readAccessPlanes(nostr, community!, gaps, signal, { partial: true, me }),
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
