import { useNostr } from "@nostrify/react";
import { forgetHistoryViews } from "@/concord/lib/history";
import { forgetWriterKeys } from "@/concord/lib/writerKeys";
import { noteRefused, refusedBefore } from "@/concord/lib/blobOnce";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useRemoveRailKey } from "@/hooks/useRemoveRailKey";
import { useStableCallback } from "@/hooks/useStableCallback";
import { useEventStore } from "@/hooks/useEventStore";
import { selfStateRelays } from "@/contexts/AppContext";
import { useIsBlocked } from "@/lib/blocklistStore";
import { readFolded, readFoldedShared, writeFolded } from "@/lib/foldedCache";
import {
  addToList,
  communityListFoldKey,
  EMPTY_COMMUNITY_LIST,
  isExcluded,
  isLive,
  liveEntries,
  markExcluded,
  mergeCommunityLists,
  refreshChannels,
  refreshCurrent,
  refreshRelays,
  reviseSnapshots,
  rehydrateCommunity,
  removeFromList,
  replayedAddStanding,
  setControlRoot,
  type CommunityList,
  type PersistedCommunityList,
  type CommunityListEntry,
  type JoinMaterial,
} from "@/concord/lib/communityList";
import {
  defragment,
  emptyFragList,
  fragment,
  parseFragList,
  serializeFragList,
  wireEntry,
  type FragList,
} from "@/concord/lib/listFrag";
import { useCommunityPreview } from "@/concord/lib/communityPreview";
import { hydratePendingJoins, pendingJoinEntriesFor, subscribePendingJoins } from "@/concord/lib/pendingJoins";
import { KIND_COMMUNITY_LIST_FRAG, KIND_COMMUNITY_LIST_RETIRED } from "@/concord/lib/kinds";
import type { Community } from "@/concord/lib/types";
import { canPinNip07, globalNip07 } from "@/lib/nip07Pin";
import { isSignerDecline } from "@/lib/signerAnswers";
import { RESCUE_RELAYS } from "@/lib/platform";
import { logSync } from "@/lib/syncLog";
import { publishSignedEventToRelays, uniqueRelayUrls } from "@/lib/nip65";
import { queryRelayStrict, type ReqRelay } from "@/lib/strictRelayQuery";
import {
  queueSignedEvent,
  recordQueuedPublishAttempt,
} from "@/lib/publishOutbox";

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { BoundedMap } from "@/lib/boundedMap";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { NUser } from "@nostrify/react/login";
import type { NostrRumor } from "@/lib/nostrRumor";
import { t } from "@/i18n";
import { nowSecs } from "@/lib/relayClock";

/**
 * The user's Concord Community List — kind-33302 fragment events, NIP-44
 * encrypted to self (CORD-02 §8). The List IS the vault (community roots and
 * private-channel keys). One addressable event per fragment (`d` = index); a
 * reader holds the COMPLETE list when it has every index below the declared total.
 *
 * CORD-02 §8 disciplines:
 *  - Newest wins PER INDEX; an age tie falls to the lowest event id.
 *  - `frags` disagreement resolves to the newest fragment; a tie to the LARGER count.
 *  - A short read is read-only (a write would drop memberships in missing fragments).
 *  - Every write is read-modify-write; byte-identical fragments are skipped.
 *  - Seeding (first write, migrating off retired 13302) requires a CONFIRMED-empty
 *    read, relay by relay; any error means no seed. Latched once it lands.
 *  - Every write is logged.
 *
 * Locally: plaintext-first boot from the folded cache, decrypt-once memo, an
 * undecryptable read never clobbers a populated list, and mutations are
 * serialized with strictly-increasing per-fragment `created_at`.
 */

export type ListData = {
  event: NostrRumor | null;
  list: CommunityList;
  decryptFailed?: boolean;
  /** An explicit self-state relay missed the last safe read; poll until it can be repaired. */
  repairPending?: boolean;
  /** The signer said no to a fragment: the repair isn't polled for, as each poll would ask it again. */
  refused?: boolean;
  /** Fragment heads the signer gave no plaintext for, to put to it again from a click. */
  unopened?: NostrRumor[];
  /**
   * A fragment head on the wire couldn't be opened, so every write refuses
   * (`updateCommunityList`) even while a held copy keeps the rail populated.
   */
  unreadable?: boolean;
  /** A fragment head decrypted but isn't a fragment: no signer retry will open it. */
  malformed?: boolean;
  /** A fragment head is among `unopened`: the rest are older editions. */
  headUnopened?: boolean;
};
export type PersistedList = PersistedCommunityList;

export const listQueryKey = (pubkey: string | undefined) => ["concord", "list", pubkey] as const;
const foldKeyOf = communityListFoldKey;

/** Latch: this account has written the fragmented list at least once. */
const seedKeyOf = (pubkey: string) => `concord2-list-seeded:${pubkey}`;
/** Legacy STOCK rescue is retried independently of whether 33302 was seeded. */
const retiredRescueKeyOf = (pubkey: string) => `concord2-retired-list-rescued:${pubkey}`;

/**
 * Junk ceiling on a wire-declared `frags` (~230MB of list); honoring more would
 * let one bad fragment drive an unbounded scan every sync.
 */
const MAX_DECLARED_FRAGS = 4096;
/** Per-coordinate relay divergence bound; four stock relays plus user relays stay far below it. */
const MAX_DIVERGENT_EDITIONS = 32;
const FRAGMENT_QUERY_CHUNK = 64;
const LIST_IO_TIMEOUT_MS = 8_000;
const LIST_REPAIR_REFETCH_MS = 60_000;
const LIST_REPAIR_MAX_MS = 60 * 60_000;

/**
 * Each account's last reconcile publish and how many have gone out in a row
 * without the wire reading back converged. The reconcile re-runs whenever its
 * own publish echoes back on the self-sync stream, so a relay that keeps reading
 * as stale would otherwise drive it at network speed; and a fixed minute still
 * re-sent the whole list to every self relay — and every device subscribed to
 * them — once a minute for as long as the app stayed open.
 */
const reconcilePublishes = new Map<string, { at: number; streak: number }>();

/** How long after its last publish an account's still-stale reconcile waits. */
function reconcileSpacingMs(pubkey: string | undefined): number {
  const streak = pubkey ? reconcilePublishes.get(pubkey)?.streak ?? 0 : 0;
  return Math.min(LIST_REPAIR_REFETCH_MS * 2 ** Math.max(0, streak - 1), LIST_REPAIR_MAX_MS);
}

/** Test seam. */
export function _resetReconcilePublishClock(): void {
  reconcilePublishes.clear();
  refusedFragments.clear();
}

/**
 * Fragments a relay refused for good (relayRefusal.ts), by account, relay and index,
 * holding the refused bytes' digest. Those bytes can't land there, so neither the
 * reconcile nor a write counts that relay stale for them until the fragment changes.
 * Per session: a launch tries once more.
 */
const refusedFragments = new BoundedMap<string, string>({ name: "concord-list-refusals", max: 256 });

const refusalKey = (pubkey: string, relay: string, index: number) => `${pubkey}|${relay}|${index}`;
const utf8 = new TextEncoder();

function fragmentDigest(frag: FragList): string {
  return bytesToHex(sha256(utf8.encode(serializeFragList(frag))));
}

function refusedThere(pubkey: string | undefined, relay: string, index: number, frag: FragList): boolean {
  if (!pubkey) return false;
  const refused = refusedFragments.get(refusalKey(pubkey, relay, index));
  return refused !== undefined && refused === fragmentDigest(frag);
}

function noteRefusals(pubkey: string, relays: readonly string[], index: number, frag: FragList): void {
  if (relays.length === 0) return;
  const digest = fragmentDigest(frag);
  for (const relay of relays) refusedFragments.set(refusalKey(pubkey, relay, index), digest);
  logSync("list2", `fragment ${index} refused for good by ${relays.join(", ")} — not resending these bytes there`);
}

/** Shared by the mutation and the reconcile's am-I-racing-a-mutation check. */
const LIST_MUTATION_KEY = ["concord-list"] as const;

type NostrLike = {
  query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrRumor[]>;
  group?(relays: string[]): { query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrRumor[]> };
  relay?(url: string): {
    query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrRumor[]>;
    req?: ReqRelay["req"];
    event(event: NostrEvent, opts?: { signal?: AbortSignal }): Promise<unknown>;
  };
  event?(event: NostrEvent, opts?: { signal?: AbortSignal }): Promise<unknown>;
};

/** A client proven able to reach a named relay. */
type PublishingNostr = NostrLike & { relay: NonNullable<NostrLike["relay"]> };

/**
 * Narrow to a client that can publish — the client ITSELF, never
 * `{ relay: nostr.relay }`: `relay()` reads `this.pool`, so a lifted method throws
 * (while test doubles wouldn't notice).
 */
function canPublish(client: NostrLike): client is PublishingNostr {
  return typeof client.relay === "function";
}

/**
 * Carry forward removals recorded locally while a network read was in flight,
 * so a sync that snapshotted the cache before a leave can't undo it. Tombstones
 * only: they're monotonic (newer `removed_at` wins).
 */
function withLocalTombstones(list: CommunityList, local: CommunityList | undefined): CommunityList {
  if (!local || local.tombstones.length === 0) return list;
  const held = new Map(list.tombstones.map((t) => [t.community_id, t.removed_at]));
  const newer = local.tombstones.filter((t) => t.removed_at > (held.get(t.community_id) ?? -Infinity));
  return newer.length === 0 ? list : mergeCommunityLists(list, { entries: [], tombstones: newer });
}

/**
 * A fragment decrypt's outcome. `failed`: the signer gave no plaintext (one
 * that doesn't parse is `frag: null` without it); `refused`: it said no.
 */
interface FragOpening {
  frag: FragList | null;
  failed?: boolean;
  refused?: boolean;
  /** Decrypted, but not a fragment: the signer isn't at fault and asking again won't help. */
  malformed?: boolean;
}

/**
 * Decode-once memo for fragment decrypts, keyed by event id. Capped (every
 * publish mints new ids): evicts the oldest half at the cap.
 */
const fragDecryptMemo = new Map<string, Promise<FragOpening>>();
const FRAG_MEMO_CAP = 1024;

function memoFragDecrypt(id: string, work: Promise<FragOpening>): void {
  if (fragDecryptMemo.size >= FRAG_MEMO_CAP) {
    let drop = fragDecryptMemo.size / 2;
    for (const key of fragDecryptMemo.keys()) {
      if (drop-- <= 0) break;
      fragDecryptMemo.delete(key);
    }
  }
  fragDecryptMemo.set(id, work);
}

/** Forget every decrypted fragment (the user's community list, with its secrets). Logout. */
export function clearCommunityListMemory(): void {
  fragDecryptMemo.clear();
  heldLocally.clear();
}

function dTagOf(event: NostrRumor): string | undefined {
  return event.tags.find((t) => t[0] === "d")?.[1];
}

/** The fragment index off the `d` tag — a bare decimal, or the event is not a fragment. */
export function fragIndexOf(event: NostrRumor): number | undefined {
  const d = dTagOf(event);
  if (d === undefined || !/^\+?[0-9]+$/.test(d)) return undefined;
  const index = Number(d);
  return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

/**
 * One read's asks of the signer. A read decodes the same fragments several
 * times over (combined, wire-only, per relay), and a prompting signer (Din)
 * would otherwise show a question for each pass at one ciphertext.
 */
export interface DecryptPass {
  /** Fragments the signer gave no plaintext for, or wasn't asked about after a no. */
  failed: Set<string>;
  /** It said no (`NotAllowedError`): nothing more is asked in this read. */
  refused: boolean;
  /** Fragments that decrypted to something that isn't a fragment. */
  malformed: Set<string>;
}

function newDecryptPass(): DecryptPass {
  return { failed: new Set(), refused: false, malformed: new Set() };
}

async function decryptFragment(
  event: NostrRumor,
  signer: NUser["signer"],
  selfPubkey: string,
  pass: DecryptPass = newDecryptPass(),
): Promise<FragList | null> {
  const nip44 = signer.nip44;
  if (!nip44) return null;
  let work = fragDecryptMemo.get(event.id);
  if (!work) {
    if (pass.refused || pass.failed.has(event.id)) {
      pass.failed.add(event.id);
      return null;
    }
    work = (async (): Promise<FragOpening> => {
      let plaintext: string;
      try {
        plaintext = await nip44.decrypt(selfPubkey, event.content);
      } catch (err) {
        console.warn("Failed to decrypt Concord community list fragment:", err);
        fragDecryptMemo.delete(event.id); // let a later read retry a transient failure
        return { frag: null, failed: true, refused: isSignerDecline(err) };
      }
      try {
        return { frag: parseFragList(plaintext) };
      } catch (err) {
        // Kept: the signer would give the same plaintext again.
        console.warn("Unparseable Concord community list fragment:", err);
        return { frag: null, malformed: true };
      }
    })();
    memoFragDecrypt(event.id, work);
  }
  const opening = await work;
  if (opening.failed) {
    pass.failed.add(event.id);
    if (opening.refused) pass.refused = true;
  }
  if (opening.malformed) pass.malformed.add(event.id);
  return opening.frag;
}

/**
 * Put the fragments a read couldn't open to the signer again, now, from the
 * click that asks for it: Din puts a question on screen only right after a
 * press in the page, so a retry that read every relay first was asked with a
 * notification, or refused unasked. True when none failed; a refetch then
 * reads them from the memo without asking again.
 */
export async function openCommunityListFragments(
  user: NUser,
  events: readonly NostrRumor[],
): Promise<boolean> {
  const pass = newDecryptPass();
  for (const event of events) await decryptFragment(event, user.signer, user.pubkey, pass);
  return pass.failed.size === 0;
}

/** A fragment fetch: the unioned list plus each index's `created_at` so writes can exceed it. */
export interface FragSet {
  list: CommunityList;
  /** Per index, the newest known wire or authenticated local created_at floor. */
  createdAt: Map<number, number>;
  /** `frags` as declared by the newest fragment seen (age tie → larger). */
  declared: number;
  /** The winning parsed fragment per index, so rewrites can skip identical ones. */
  readFrags: Map<number, FragList>;
  /** The signed relay-read winner for each coordinate, used for exact mirroring. */
  winningEvents: Map<number, NostrRumor>;
  /** The newest known wire or authenticated local event (for cache identity / logging). */
  newestEvent: NostrRumor | null;
  /** Coverage, not agreement: an index at every slot below `declared`. */
  complete: boolean;
  /** The wire declared more fragments than this client will ever scan. */
  declaredOverflow: boolean;
}

/** The explicit rescue/write set for the encrypted Concord vault. */
export function communityListRelays(selfRelays: Iterable<string>): string[] {
  return uniqueRelayUrls([...selfRelays, ...RESCUE_RELAYS]);
}

function newestEventFirst(a: NostrRumor, b: NostrRumor): number {
  return b.created_at - a.created_at || a.id.localeCompare(b.id);
}

const OLDER_EDITION = "list-older";

/**
 * An older edition the signer gave nothing for is held back like a writer key blob
 * (`blobOnce`): a no waits the hour, a failure until the signer answers a decrypt.
 * Asked on every read, a copy that will never open (encrypted as another account)
 * would put a prompt up at each repair poll. The member's retry asks it directly.
 */
async function decryptOlderEdition(event: NostrRumor, user: NUser, pass: DecryptPass): Promise<FragList | null> {
  if (!fragDecryptMemo.has(event.id) && !pass.failed.has(event.id) && refusedBefore(OLDER_EDITION, user.pubkey, event.id)) {
    pass.failed.add(event.id);
    return null;
  }
  const asks = !pass.refused && !pass.failed.has(event.id);
  const frag = await decryptFragment(event, user.signer, user.pubkey, pass);
  if (!frag && asks && pass.failed.has(event.id)) {
    noteRefused(OLDER_EDITION, user.pubkey, event.id, undefined, !pass.refused);
  }
  return frag;
}

/** Decode and resolve a set of fragment events without doing network I/O. */
export async function decodeCommunityListFragments(
  sourceEvents: Iterable<NostrRumor>,
  user: NUser,
  pass: DecryptPass = newDecryptPass(),
): Promise<{ set: FragSet | null; unreadable: boolean; malformed: boolean; headUnopened: boolean; unopened: NostrRumor[] }> {
  const events = new Map<string, NostrRumor>();
  for (const event of sourceEvents) events.set(event.id, event);
  if (events.size === 0) return { set: null, unreadable: false, malformed: false, headUnopened: false, unopened: [] };

  // Resolve each coordinate BEFORE decrypting: falling back to an older readable
  // copy when the head is unreadable would base writes on stale plaintext.
  const editions = new Map<number, NostrRumor[]>();
  for (const event of events.values()) {
    const index = fragIndexOf(event);
    if (index === undefined) continue;
    const held = editions.get(index) ?? [];
    held.push(event);
    editions.set(index, held);
  }
  const newest = new Map<number, { at: number; id: string; frag: FragList; event: NostrRumor }>();
  const unopened: NostrRumor[] = [];
  /** Older editions the signer gave nothing for: asked about after the heads, which writes need. */
  const unopenedOlder: NostrRumor[] = [];
  let unreadable = false;
  /** A head that decrypted but didn't parse. */
  let malformed = false;
  let list = EMPTY_COMMUNITY_LIST;
  let readableEditions = 0;
  for (const index of [...editions.keys()].sort((a, b) => a - b)) {
    const candidates = editions.get(index)!
      .sort(newestEventFirst)
      .slice(0, MAX_DIVERGENT_EDITIONS);
    const head = candidates[0]!;
    const headFrag = await decryptFragment(head, user.signer, user.pubkey, pass);
    if (!headFrag) {
      unreadable = true;
      if (pass.failed.has(head.id)) unopened.push(head);
      if (pass.malformed.has(head.id)) malformed = true;
    } else {
      newest.set(index, {
        at: head.created_at,
        id: head.id,
        frag: headFrag,
        event: head,
      });
    }

    // Older divergent relay editions are CRDT inputs, not fallbacks: fold every
    // readable one oldest → newest so facts held only by a lagging relay survive.
    // An unreadable head still blocks writes; losers never become authoritative.
    for (const event of [...candidates].reverse()) {
      const frag = event.id === head.id
        ? headFrag
        : await decryptOlderEdition(event, user, pass);
      if (!frag) {
        if (event.id !== head.id && pass.failed.has(event.id)) unopenedOlder.push(event);
        continue;
      }
      readableEditions += 1;
      list = mergeCommunityLists(list, defragment([frag]));
    }
  }
  const headUnopened = unopened.length > 0;
  unopened.push(...unopenedOlder);
  if (readableEditions === 0) {
    logSync("list2", `${events.size} fragment event(s) fetched, none readable — treating as no news`);
    return { set: null, unreadable: editions.size > 0, malformed, headUnopened, unopened };
  }

  let wireDeclared = 1;
  let best: { at: number; frags: number } | undefined;
  for (const { at, frag } of newest.values()) {
    if (!best || at > best.at || (at === best.at && frag.frags > best.frags)) {
      best = { at, frags: frag.frags };
    }
  }
  if (best) wireDeclared = Math.max(best.frags, 1);
  const declaredOverflow = wireDeclared > MAX_DECLARED_FRAGS;
  const declared = Math.min(wireDeclared, MAX_DECLARED_FRAGS);

  const indices = [...newest.keys()].sort((a, b) => a - b);
  const readFrags = new Map<number, FragList>(indices.map((i) => [i, newest.get(i)!.frag]));
  const winningEvents = new Map<number, NostrRumor>(indices.map((i) => [i, newest.get(i)!.event]));
  const createdAt = new Map<number, number>(indices.map((i) => [i, newest.get(i)!.at]));
  let complete = !declaredOverflow;
  for (let i = 0; complete && i < declared; i++) complete = createdAt.has(i);
  const newestEvent = [...winningEvents.values()].sort(newestEventFirst)[0] ?? null;
  if (!complete) {
    logSync("list2", `INCOMPLETE: hold ${createdAt.size} of ${declared} fragment(s) — reading, refusing to write`);
  }
  return {
    set: {
      list,
      createdAt,
      declared,
      readFrags,
      winningEvents,
      newestEvent,
      complete,
      declaredOverflow,
    },
    unreadable,
    malformed,
    headUnopened,
    unopened,
  };
}

async function queryCommunityRelays(
  nostr: NostrLike,
  relayUrls: string[],
  filters: NostrFilter[],
  signal?: AbortSignal,
): Promise<{
  events: NostrRumor[];
  /** Events retain their source so an aggregate winner cannot hide a stale relay. */
  eventsByRelay: Map<string, NostrRumor[]>;
  answered: string[];
  failed: string[];
}> {
  const timeout = () => AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(LIST_IO_TIMEOUT_MS),
  ]);
  if (relayUrls.length === 0 || !nostr.relay) {
    if (typeof nostr.query !== "function") {
      return { events: [], eventsByRelay: new Map(), answered: [], failed: relayUrls };
    }
    try {
      const events = await nostr.query(filters, { signal: timeout() });
      // A pool-wide result can't prove any relay reached EOSE: readable, never writable evidence.
      return { events, eventsByRelay: new Map(), answered: [], failed: relayUrls };
    } catch {
      return { events: [], eventsByRelay: new Map(), answered: [], failed: relayUrls };
    }
  }
  const settled = await Promise.allSettled(
    relayUrls.map((url) => nostr.relay!(url).query(filters, { signal: timeout() })),
  );
  const byId = new Map<string, NostrRumor>();
  const eventsByRelay = new Map<string, NostrRumor[]>();
  const answered: string[] = [];
  const failed: string[] = [];
  for (let index = 0; index < settled.length; index++) {
    const result = settled[index]!;
    const url = relayUrls[index]!;
    if (result.status !== "fulfilled") {
      failed.push(url);
      continue;
    }
    answered.push(url);
    eventsByRelay.set(url, result.value);
    for (const event of result.value) byId.set(event.id, event);
  }
  return { events: [...byId.values()], eventsByRelay, answered, failed };
}

export interface CommunityListFetchResult {
  set: FragSet | null;
  unreadable: boolean;
  /** A fragment head decrypted but isn't a fragment. */
  malformed: boolean;
  /** A fragment head is among `unopened`. */
  headUnopened: boolean;
  /** The signer said no to a fragment (`NotAllowedError`), rather than failing. */
  refused: boolean;
  /** Fragment heads the signer gave no plaintext for. */
  unopened: NostrRumor[];
  /** Relay-local authoritative fragment heads, only for fully answered relays. */
  readFragsByRelay: Map<string, Map<number, FragList>>;
  /** Explicit destinations that completed every query needed for this read. */
  answered: string[];
  failed: string[];
  targets: string[];
  /** Per index, the newest `created_at` of any fragment seen, readable or not. */
  seenCreatedAt: Map<number, number>;
}

/**
 * Fetch and union the account's 33302 fragments, reading each self-state/NIP-65
 * relay AND the stock CORD rescue set independently (a partial publish may leave
 * fragments on either side). `null` when none exist; all-unreadable is `unreadable`.
 */
export async function fetchCommunityListFragments(
  nostr: NostrLike,
  user: NUser,
  selfRelays: Iterable<string>,
  signal?: AbortSignal,
  localEvents: Iterable<NostrRumor> = [],
  wireSeedEvents: Iterable<NostrRumor> = [],
): Promise<CommunityListFetchResult> {
  const targets = communityListRelays(selfRelays);
  const listFilter: NostrFilter[] = [{
    kinds: [KIND_COMMUNITY_LIST_FRAG],
    authors: [user.pubkey],
    limit: MAX_DECLARED_FRAGS,
  }];
  // NPool.query can't signal failure (abort returns partial results), so writers
  // never trust an empty fetch at face value. Local editions are kept separate:
  // they're authenticated CRDT input and a created_at floor, but not evidence of
  // what relays hold — else the reconcile would skip needed repairs.
  const localById = new Map<string, NostrRumor>();
  for (const event of localEvents) {
    if (event.kind === KIND_COMMUNITY_LIST_FRAG && event.pubkey === user.pubkey) {
      localById.set(event.id, event);
    }
  }
  const wireById = new Map<string, NostrRumor>();
  // Caller-fetched signed events keep their wire provenance.
  for (const event of wireSeedEvents) {
    if (event.kind === KIND_COMMUNITY_LIST_FRAG && event.pubkey === user.pubkey) {
      wireById.set(event.id, event);
    }
  }
  const wireByRelay = new Map<string, Map<string, NostrRumor>>();
  const rememberRelayEvents = (byRelay: Map<string, NostrRumor[]>) => {
    for (const [url, events] of byRelay) {
      const held = wireByRelay.get(url) ?? new Map<string, NostrRumor>();
      for (const event of events) held.set(event.id, event);
      wireByRelay.set(url, held);
    }
  };
  const combinedEvents = () => new Map([
    ...wireById,
    ...localById,
  ]).values();
  const initial = await queryCommunityRelays(nostr, targets, listFilter, signal);
  const answered = new Set(initial.answered);
  const failed = new Set(initial.failed);
  rememberRelayEvents(initial.eventsByRelay);
  for (const event of initial.events) wireById.set(event.id, event);
  // Shared by every decode below, so the signer is asked about each fragment once.
  const pass = newDecryptPass();
  let decoded = await decodeCommunityListFragments(combinedEvents(), user, pass);
  let wireDecoded = await decodeCommunityListFragments(wireById.values(), user, pass);

  // Some relays cap responses at 64 regardless of limit; once the lattice width
  // is known, query missing coordinates explicitly in chunks. Also query ones a
  // local edition fills, since the relay may hold a divergent fact.
  if (decoded.set && !decoded.set.declaredOverflow) {
    const missing = new Set<string>();
    for (let i = 0; i < decoded.set.declared; i++) {
      if (!wireDecoded.set?.createdAt.has(i)) missing.add(String(i));
    }
    // Aggregate coverage isn't per-relay coverage: query each answered relay's
    // missing coordinates before it can be a write target (a wholly empty EOSE needs none).
    for (const url of answered) {
      const events = wireByRelay.get(url);
      if (!events || events.size === 0) continue;
      const indices = new Set(
        [...events.values()]
          .map(fragIndexOf)
          .filter((index): index is number => index !== undefined),
      );
      for (let i = 0; i < decoded.set.declared; i++) {
        if (!indices.has(i)) missing.add(String(i));
      }
    }
    const missingIndices = [...missing];
    for (let offset = 0; offset < missingIndices.length; offset += FRAGMENT_QUERY_CHUNK) {
      const chunk = missingIndices.slice(offset, offset + FRAGMENT_QUERY_CHUNK);
      const recovery = await queryCommunityRelays(nostr, targets, [{
        kinds: [KIND_COMMUNITY_LIST_FRAG],
        authors: [user.pubkey],
        "#d": chunk,
        limit: chunk.length,
      }], signal);
      for (const url of recovery.failed) {
        failed.add(url);
        answered.delete(url);
      }
      rememberRelayEvents(recovery.eventsByRelay);
      for (const event of recovery.events) wireById.set(event.id, event);
    }
    decoded = await decodeCommunityListFragments(combinedEvents(), user, pass);
    wireDecoded = await decodeCommunityListFragments(wireById.values(), user, pass);
  }

  // These fields include authenticated local editions; the skip/mirror fields
  // stay relay-only (what the reads proved is on the wire).
  const set = decoded.set
    ? {
      ...decoded.set,
      readFrags: wireDecoded.set?.readFrags ?? new Map<number, FragList>(),
      winningEvents: wireDecoded.set?.winningEvents ?? new Map<number, NostrRumor>(),
    }
    : null;
  const readFragsByRelay = new Map<string, Map<number, FragList>>();
  for (const url of answered) {
    const relayDecoded = await decodeCommunityListFragments(
      wireByRelay.get(url)?.values() ?? [],
      user,
      pass,
    );
    // An absent relay map is unproven, and never written to.
    if (relayDecoded.unreadable) continue;
    readFragsByRelay.set(url, relayDecoded.set?.readFrags ?? new Map());
  }
  const unopened = new Map([...decoded.unopened, ...wireDecoded.unopened].map((event) => [event.id, event]));
  const seenCreatedAt = new Map<number, number>();
  for (const event of combinedEvents()) {
    const index = fragIndexOf(event);
    if (index === undefined) continue;
    seenCreatedAt.set(index, Math.max(seenCreatedAt.get(index) ?? 0, event.created_at));
  }
  return {
    set,
    unreadable: decoded.unreadable || wireDecoded.unreadable,
    malformed: decoded.malformed || wireDecoded.malformed,
    headUnopened: decoded.headUnopened || wireDecoded.headUnopened,
    refused: pass.refused,
    unopened: [...unopened.values()],
    readFragsByRelay,
    answered: [...answered],
    failed: [...failed],
    targets,
    seenCreatedAt,
  };
}

/**
 * Whether this login's encrypt can run as another account than its signature: an
 * extension that can't be pinned acts as whichever account it is on at each call,
 * and some cache `getPublicKey` for the page, so a switch between the two calls
 * goes unseen. Din and Tenna are pinned (`NBrowserSignerBtc`).
 */
function encryptMayDriftFromSign(user: NUser): boolean {
  const provider = globalNip07();
  return user.method === "extension" && provider !== undefined && !canPinNip07(provider);
}

/**
 * A decrypt that ran and failed on the ciphertext: NIP-44's own errors, which an
 * extension passes on with its prefix ("invalid MAC" from a real Sidecar as the
 * wrong account). Anything else (locked, offline, timed out, another account
 * reported by name) says nothing about which account encrypted it.
 */
function decryptRanAndFailed(err: unknown): boolean {
  const message = typeof err === "string" ? err : typeof err === "object" && err !== null ? (err as { message?: unknown }).message : undefined;
  return typeof message === "string"
    && /invalid (mac|padding|payload|base64)|unknown encryption version|could ?n[o']t decrypt/i.test(message);
}

/**
 * Encrypt and sign one fragment as this account. A fragment it can't open locks
 * the list (every write refuses while a head won't open). Where the encrypt may have
 * run as another account, it is read back after signing: as that account it won't
 * open. Not for pinned signers: Din refuses or notifies a decrypt not right after
 * a click, and anyone who reads their list already allowed decrypt elsewhere.
 */
async function sealFragment(user: NUser, frag: FragList, index: number, createdAt: number): Promise<NostrEvent> {
  const nip44 = user.signer.nip44;
  if (!nip44) throw new Error(t({ id: "useCommunityList.nip44Unsupported", defaultMessage: "NIP-44 encryption not supported by this signer" }));
  const plaintext = serializeFragList(frag);
  const content = await nip44.encrypt(user.pubkey, plaintext);
  const event = await user.signer.signEvent({
    kind: KIND_COMMUNITY_LIST_FRAG,
    content,
    tags: [["d", String(index)]],
    created_at: createdAt,
  });
  if (event.pubkey !== user.pubkey) throw new Error(t({ id: "useCommunityList.signerMismatch", defaultMessage: "The signer returned a different account" }));
  if (encryptMayDriftFromSign(user)) {
    let opened: string | undefined;
    try {
      opened = await nip44.decrypt(user.pubkey, content);
    } catch (err) {
      // Only a decrypt that ran and failed says which account encrypted it.
      if (!decryptRanAndFailed(err)) throw err;
    }
    if (opened !== plaintext) {
      logSync("list2", `fragment ${index} didn't open as this account after signing — not publishing it`);
      throw new Error(t({
        id: "useCommunityList.encryptedAsOtherAccount",
        defaultMessage: "Your signer extension encrypted your community list as a different account, so it wasn't saved. Check it's on the account you're logged in with, then try again.",
      }));
    }
  }
  return event;
}

/**
 * Publish a list as fragments. Each fragment's `created_at` must exceed its
 * previous value (relays break ties by lowest id, so a same-second rewrite can
 * be lost). Fragments matching the read bytes are skipped; a shrunk set empties
 * the fragments above it. Returns the newest signed fragment event.
 */
async function publishFragments(
  nostr: NostrLike,
  user: NUser,
  list: CommunityList,
  prevCreatedAt: Map<number, number>,
  readFrags: Map<number, FragList>,
  targetRelays: Iterable<string>,
  readFragsByRelay?: ReadonlyMap<string, ReadonlyMap<number, FragList>>,
): Promise<NostrRumor | null> {
  if (!user.signer.nip44) throw new Error(t({ id: "useCommunityList.nip44Unsupported", defaultMessage: "NIP-44 encryption not supported by this signer" }));
  // Exact read cohort only: an unanswered relay may hold an unseen newer fact.
  const targets = uniqueRelayUrls(targetRelays);
  if (targets.length === 0 || !canPublish(nostr)) {
    throw new Error(t({ id: "useCommunityList.noRelayAvailable", defaultMessage: "No relay is available for your community list update" }));
  }
  const publishNostr: PublishingNostr = nostr;
  const frags = fragment(list);
  const now = nowSecs();
  const unchanged = (index: number, frag: FragList): boolean => {
    const old = readFrags.get(index);
    return old !== undefined && serializeFragList(old) === serializeFragList(frag);
  };
  const targetsNeeding = (index: number, frag: FragList): string[] => {
    if (!readFragsByRelay) return unchanged(index, frag) ? [] : targets;
    const serialized = serializeFragList(frag);
    return targets.filter((target) => {
      const relayRead = readFragsByRelay.get(target);
      // No completed, decryptable relay-local read ⇒ no authority to write there (fail closed).
      if (!relayRead) return false;
      const old = relayRead.get(index);
      if (old !== undefined && serializeFragList(old) === serialized) return false;
      return !refusedThere(user.pubkey, target, index, frag);
    });
  };
  // Persisted, not level-gated: silent non-landing writes are diagnosed after the fact.
  logSync(
    "list2",
    `publishing ${frags.length} fragment(s): ${frags.reduce((n, f) => n + f.entries.length, 0)} live entries (${list.entries.length - frags.reduce((n, f) => n + f.entries.length, 0)} retired), ${frags.reduce((n, f) => n + f.tombstones.length, 0)} tombstones`,
  );

  let skipped = 0;
  let newest: NostrRumor | null = null;
  const publishOne = async (frag: FragList, index: number, fragmentTargets: string[]) => {
    const createdAt = Math.max(now, (prevCreatedAt.get(index) ?? 0) + 1);
    const event = await sealFragment(user, frag, index, createdAt);
    // Queue the exact signed bytes and explicit targets BEFORE the network; if the
    // enqueue fails, don't publish (no retry record for a partial fan-out).
    await queueSignedEvent(event, undefined, fragmentTargets, { inheritPendingTargets: false });
    const result = await publishSignedEventToRelays(
      publishNostr,
      event,
      fragmentTargets,
      LIST_IO_TIMEOUT_MS,
    );
    await recordQueuedPublishAttempt(event.id, fragmentTargets, result.rejected, result.refused).catch(() => undefined);
    noteRefusals(user.pubkey, result.refused, index, frag);
    const retrying = result.rejected.length - result.refused.length;
    if (result.accepted.length === 0 && retrying > 0) {
      // Already durably queued: treat as pending delivery rather than rolling back,
      // and continue queueing the other changed fragments.
      logSync("list2", `fragment ${index} accepted by no relay — durably queued for retry`);
    }
    if (retrying > 0) {
      logSync(
        "list2",
        `fragment ${index} accepted by ${result.accepted.length} relay(s); ${retrying} queued for retry`,
      );
    }
    if (!newest || event.created_at >= newest.created_at) newest = event;
  };

  // DESCENDING: publishing fragment 0 (declaring a larger total) before a new top
  // index could leave the wire permanently incomplete, which blocks the repairing
  // write. Top-first, any prefix of failures leaves a complete wire.
  for (let index = frags.length - 1; index >= 0; index--) {
    const fragmentTargets = targetsNeeding(index, frags[index]);
    if (fragmentTargets.length === 0) {
      skipped++;
      continue;
    }
    await publishOne(frags[index], index, fragmentTargets);
  }
  // Empty every READ index at or above the new count (actual keys, not a range),
  // so a sparse stale fossil is cleared now.
  for (const index of [...prevCreatedAt.keys()].sort((a, b) => a - b)) {
    if (index < frags.length) continue;
    const empty = emptyFragList(frags.length);
    const fragmentTargets = targetsNeeding(index, empty);
    if (fragmentTargets.length === 0) {
      skipped++;
      continue;
    }
    await publishOne(empty, index, fragmentTargets);
  }
  if (skipped > 0) {
    logSync("list2", `${skipped} fragment(s) skipped — byte-identical to the relay copy`);
  }
  return newest;
}

/**
 * Whether publishing `frags` would change what relays hold. Must stay in
 * lockstep with {@link publishFragments}' skip logic, or the reconcile
 * publishes forever (or never). `skip` passes over an index whose bytes the
 * relay refused for good.
 */
function wireDiffers(
  frags: FragList[],
  read: Map<number, FragList>,
  skip?: (index: number, frag: FragList) => boolean,
): boolean {
  for (let i = 0; i < frags.length; i++) {
    const old = read.get(i);
    if (old && serializeFragList(old) === serializeFragList(frags[i])) continue;
    if (!skip?.(i, frags[i])) return true;
  }
  const emptyFrag = emptyFragList(frags.length);
  const empty = serializeFragList(emptyFrag);
  for (const [i, old] of read) {
    if (i < frags.length || serializeFragList(old) === empty) continue;
    if (!skip?.(i, emptyFrag)) return true;
  }
  return false;
}

/** Whether any safely answered relay is stale or missing a coordinate it could still take. */
function relayWireDiffers(
  frags: FragList[],
  reads: ReadonlyMap<string, Map<number, FragList>>,
  relays: Iterable<string>,
  pubkey: string,
): boolean {
  for (const relay of relays) {
    const read = reads.get(relay);
    // Missing provenance isn't an empty read; fail closed.
    if (read && wireDiffers(frags, read, (index, frag) => refusedThere(pubkey, relay, index, frag))) return true;
  }
  return false;
}

/** Whether a complete wire fragment set already represents this merged list. */
export function communityListWireDiffers(list: CommunityList, set: FragSet): boolean {
  return wireDiffers(fragment(list), set.readFrags);
}

/**
 * Sign a complete consolidated vault snapshot (every live and retired
 * coordinate) without publishing, so relay rotation can collapse divergent
 * editions and fan out one exact head per d-tag.
 */
export async function signCommunityListSnapshot(
  user: NUser,
  list: CommunityList,
  previous: FragSet | null,
): Promise<NostrEvent[]> {
  if (!user.signer.nip44) throw new Error(t({ id: "useCommunityList.nip44Unsupported", defaultMessage: "NIP-44 encryption not supported by this signer" }));
  const frags = fragment(list);
  const indices = new Set<number>([
    ...frags.map((_, index) => index),
    ...(previous ? previous.createdAt.keys() : []),
  ]);
  const now = nowSecs();
  const events: NostrEvent[] = [];
  for (const index of [...indices].sort((a, b) => b - a)) {
    const frag = frags[index] ?? emptyFragList(frags.length);
    events.push(await sealFragment(user, frag, index, Math.max(now, (previous?.createdAt.get(index) ?? 0) + 1)));
  }
  return events;
}

/**
 * Every relay answered EOSE with zero fragments — the only "empty" strong enough
 * to seed over. Asked one at a time; any error is a FAILED read and never seeds.
 */
async function confirmedEmptyFragmentRelays(
  nostr: NostrLike,
  pubkey: string,
  relays: string[],
): Promise<{ answered: string[]; sawFragments: boolean }> {
  if (relays.length === 0 || !nostr.relay) return { answered: [], sawFragments: false };
  const filter: NostrFilter[] = [{ kinds: [KIND_COMMUNITY_LIST_FRAG], authors: [pubkey], limit: 1 }];
  const answered: string[] = [];
  let sawFragments = false;
  for (const url of relays) {
    try {
      // Strict: a CLOSED read (auth-required, rate-limited) resolves empty via `query()`.
      const relay = nostr.relay(url);
      const signal = AbortSignal.timeout(8000);
      const events = relay.req
        ? await queryRelayStrict({ req: relay.req.bind(relay) }, filter, { signal })
        : await relay.query(filter, { signal });
      answered.push(url);
      if (events.length > 0) sawFragments = true;
    } catch {
      // Unanswered relays are excluded from this write cohort (they may hold richer editions).
    }
  }
  return { answered, sawFragments };
}

/**
 * First write of the §8 List for an account with none (e.g. upgrading from the
 * retired single-event list, whose memberships exist only locally). Latched
 * once it lands; requires per-relay confirmed emptiness so a merely FAILED read
 * can't overwrite a sibling device's tombstones.
 */
async function seedCommunityList(
  nostr: NostrLike,
  user: NUser,
  queryClient: QueryClient,
  selfRelays: string[],
): Promise<void> {
  const alreadySeeded = await readFolded<boolean>(seedKeyOf(user.pubkey));
  const cached = queryClient.getQueryData<ListData>(listQueryKey(user.pubkey));
  const local = cached?.list ?? (await readFolded<PersistedList>(foldKeyOf(user.pubkey)))?.list;

  // The retired 13302 list is read exactly ONCE, here, as a rescue source: local
  // state is evictable, and a fresh device would otherwise lose the vault. A
  // rescue failure DEFERS the seed rather than latching away the only retry.
  let rescued: CommunityList | undefined;
  if (!(await readFolded<boolean>(retiredRescueKeyOf(user.pubkey)))) {
    try {
      const rescue = await fetchRetiredList(nostr, user, selfRelays);
      rescued = rescue.list;
      if (rescue.complete) await writeFolded(retiredRescueKeyOf(user.pubkey), true);
    } catch (err) {
      logSync(
        "list2",
        `retired-list rescue failed (${err instanceof Error ? err.message : String(err)}); retrying on a later sync`,
      );
    }
  }
  const source = local && rescued ? mergeCommunityLists(local, rescued) : (local ?? rescued);
  if (!source || (source.entries.length === 0 && source.tombstones.length === 0)) return;
  if (alreadySeeded) {
    // A prior seed may still be propagating; keep rescued facts durable and let
    // the reconcile republish the union.
    if (rescued) {
      const event = cached?.event ?? null;
      await writeFolded(foldKeyOf(user.pubkey), { event, list: source } satisfies PersistedList);
      queryClient.setQueryData<ListData>(listQueryKey(user.pubkey), { event, list: source });
    }
    return;
  }

  const confirm = communityListRelays(selfRelays);
  const empty = await confirmedEmptyFragmentRelays(nostr, user.pubkey, confirm);
  const canonical = uniqueRelayUrls(selfRelays);
  const requiredFloor = canonical.length > 0 ? canonical : uniqueRelayUrls(RESCUE_RELAYS);
  if (empty.sawFragments || !empty.answered.some((url) => requiredFloor.includes(url))) {
    logSync("list2", "seed DEFERRED — the empty read is unconfirmed; retrying on a later sync");
    return;
  }
  logSync(
    "list2",
    `no fragments held anywhere (confirmed per relay) — seeding from ${rescued ? "local state + the retired 13302" : "local state"}`,
  );
  try {
    const newest = await publishFragments(nostr, user, source, new Map(), new Map(), empty.answered);
    await writeFolded(seedKeyOf(user.pubkey), true);
    void writeFolded(foldKeyOf(user.pubkey), { event: newest, list: source } satisfies PersistedList);
    if (newest) {
      queryClient.setQueryData<ListData>(listQueryKey(user.pubkey), { event: newest, list: source });
    }
  } catch (err) {
    logSync("list2", `seed failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Best-effort read of the retired kind-13302 list. `complete` means every
 * historical STOCK rescue source answered at least once; until then, retry.
 */
async function fetchRetiredList(
  nostr: NostrLike,
  user: NUser,
  selfRelays: Iterable<string>,
): Promise<{ list?: CommunityList; complete: boolean }> {
  if (!user.signer.nip44) return { complete: false };
  const filter: NostrFilter[] = [
    { kinds: [KIND_COMMUNITY_LIST_RETIRED], authors: [user.pubkey], limit: 1 },
  ];
  const latest = (await queryCommunityRelays(
    nostr,
    communityListRelays(selfRelays),
    filter,
  ));
  const answered = new Set(latest.answered);
  const complete = uniqueRelayUrls(RESCUE_RELAYS).every((url) => answered.has(url));
  const event = latest.events.sort(newestEventFirst)[0];
  if (!event?.content) return { complete };
  const plaintext = await user.signer.nip44.decrypt(user.pubkey, event.content);
  const parsed = JSON.parse(plaintext) as Partial<CommunityList>;
  return {
    complete,
    list: {
      ...parsed,
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      tombstones: Array.isArray(parsed.tombstones) ? parsed.tombstones : [],
    } as CommunityList,
  };
}

/**
 * The list as held now, for a read that came back with nothing to merge: the
 * cached list, else the one the read started with, else the folded copy. Not
 * `prev` first: the boot seed may land while the read is out, or not at all
 * before it returns.
 */
async function heldList(
  queryClient: QueryClient,
  pubkey: string,
  prev: ListData | undefined,
): Promise<ListData | undefined> {
  const queryKey = listQueryKey(pubkey);
  const held = queryClient.getQueryData<ListData>(queryKey) ?? prev;
  if (held) return held;
  const persisted = await readFolded<PersistedList>(foldKeyOf(pubkey));
  return queryClient.getQueryData<ListData>(queryKey)
    ?? (persisted ? { event: persisted.event ?? null, list: persisted.list } : undefined);
}

/**
 * Fetch, union, and merge the 33302 fragments into the cached list (shared by
 * the queryFn and the post-login gate). Merge-never-replace; persists to the
 * folded cache. `selfRelays` enables confirmed-empty seeding.
 */
export async function syncCommunityList(
  nostr: NostrLike,
  user: NUser,
  queryClient: QueryClient,
  signal?: AbortSignal,
  selfRelays?: string[],
  seedEvents: Iterable<NostrRumor> = [],
): Promise<ListData> {
  const queryKey = listQueryKey(user.pubkey);
  const prev = queryClient.getQueryData<ListData>(queryKey);
  const read = await fetchCommunityListFragments(
    nostr,
    user,
    selfRelays ?? [],
    signal,
    seedEvents,
  );
  const { set, unreadable } = read;
  const explicit = uniqueRelayUrls(selfRelays ?? []);
  const repairFloor = explicit.length > 0 ? explicit : uniqueRelayUrls(RESCUE_RELAYS);
  const repairPending = selfRelays !== undefined && (
    unreadable
    || Boolean(set && !set.complete)
    || read.failed.some((url) => repairFloor.includes(url))
  );

  if (!set) {
    if (unreadable) {
      // Never let an undecryptable read clobber a populated list.
      const held = await heldList(queryClient, user.pubkey, prev);
      return {
        ...(held ?? { event: null, list: EMPTY_COMMUNITY_LIST, decryptFailed: true }),
        repairPending,
        refused: read.refused || undefined,
        unopened: read.unopened,
        unreadable: true,
        malformed: read.malformed || undefined,
        headUnopened: read.headUnopened || undefined,
      };
    }
    logSync("list2", "relay fetch: no fragments");
    if (selfRelays) await seedCommunityList(nostr, user, queryClient, selfRelays);
    const next = await heldList(queryClient, user.pubkey, prev) ?? { event: null, list: EMPTY_COMMUNITY_LIST };
    return { ...next, repairPending, refused: undefined, unopened: undefined, unreadable: undefined, malformed: undefined, headUnopened: undefined };
  }

  logSync(
    "list2",
    `relay fetch: ${set.createdAt.size} of ${set.declared} fragment(s), ${set.list.entries.length} entries, ${set.list.tombstones.length} tombstones`,
  );

  // Merge, never replace, so a short read can't drop rooms. Fall back to the
  // folded plaintext when the cache isn't primed (it holds the retired list's memberships).
  const local =
    queryClient.getQueryData<ListData>(queryKey)?.list
    ?? prev?.list
    ?? (await readFolded<PersistedList>(foldKeyOf(user.pubkey)))?.list;
  let retired: CommunityList | undefined;
  if (!(await readFolded<boolean>(retiredRescueKeyOf(user.pubkey)))) {
    try {
      const rescue = await fetchRetiredList(nostr, user, selfRelays ?? []);
      retired = rescue.list;
      if (rescue.complete) await writeFolded(retiredRescueKeyOf(user.pubkey), true);
    } catch (error) {
      logSync(
        "list2",
        `retired-list rescue failed (${error instanceof Error ? error.message : String(error)}); retrying on a later sync`,
      );
    }
  }
  const liveAndLocal = local ? mergeCommunityLists(local, set.list) : set.list;
  // Fold in leaves taken during the rescue round, or this write restores them on disk.
  // Revised against the wire (CORD-02 §8), so a union the reconcile publishes outranks the copy it read.
  const merged = reviseSnapshots(
    set.list,
    withLocalTombstones(
      retired ? mergeCommunityLists(liveAndLocal, retired) : liveAndLocal,
      queryClient.getQueryData<ListData>(queryKey)?.list,
    ),
    wireEntry,
  );
  const next: ListData = {
    event: set.newestEvent,
    list: merged,
    decryptFailed: false,
    repairPending,
    refused: read.refused || undefined,
    unopened: read.unopened.length > 0 ? read.unopened : undefined,
    unreadable: unreadable || undefined,
    malformed: read.malformed || undefined,
    headUnopened: read.headUnopened || undefined,
  };
  void writeFolded(foldKeyOf(user.pubkey), { event: set.newestEvent, list: merged } satisfies PersistedList);

  // Reconcile — the migration write. An account whose other client already seeded
  // §8 may have a wire lacking this device's retired-13302 memberships with no
  // edit left to trigger a write (CORD-02 §8's stranding trap), so publish when
  // the union differs after a COMPLETE read; the no-op skip makes it free once
  // converged. Skipped while a list mutation is in flight (a same-second
  // lowest-id race it could lose); the next sync re-arms it.
  const canonical = uniqueRelayUrls(selfRelays ?? []);
  const requiredFloor = canonical.length > 0 ? canonical : uniqueRelayUrls(RESCUE_RELAYS);
  const hasCanonicalAnswer = read.answered.some((url) => requiredFloor.includes(url));
  if (selfRelays && set.complete && !unreadable && hasCanonicalAnswer && user.signer.nip44
    && queryClient.isMutating({ mutationKey: LIST_MUTATION_KEY }) === 0) {
    try {
      const rebuilt = fragment(merged);
      const nowSec = nowSecs();
      const newestEdition = Math.max(0, ...set.createdAt.values());
      const lastPublish = reconcilePublishes.get(user.pubkey)?.at ?? 0;
      const stale = relayWireDiffers(rebuilt, read.readFragsByRelay, read.answered, user.pubkey);
      if (!stale) reconcilePublishes.delete(user.pubkey);
      if (stale && newestEdition >= nowSec) {
        // An edition dated now or later is already out. Ditto-family relays hide
        // future-dated events from queries, so one reads as missing there, and
        // each republish (created_at = previous + 1) would date the next further
        // ahead: a loop that feeds itself. Wait for the clock instead.
        next.repairPending = true;
        logSync("list2", `reconcile: newest edition is ${newestEdition - nowSec}s ahead of the clock — not republishing yet`);
      } else if (stale && Date.now() - lastPublish < reconcileSpacingMs(user.pubkey)) {
        next.repairPending = true;
        logSync("list2", "reconcile: published recently — waiting for the next repair poll");
      } else if (stale) {
        // EVENT acceptance doesn't prove the head is query-visible yet; keep polling.
        next.repairPending = true;
        const streak = (reconcilePublishes.get(user.pubkey)?.streak ?? 0) + 1;
        reconcilePublishes.set(user.pubkey, { at: Date.now(), streak });
        logSync("list2", "reconcile: the union or a relay-local copy is stale — publishing it");
        const newest = await publishFragments(
          nostr,
          user,
          merged,
          set.createdAt,
          set.readFrags,
          read.answered,
          read.readFragsByRelay,
        );
        void writeFolded(seedKeyOf(user.pubkey), true);
        if (newest) next.event = newest;
      }
    } catch (err) {
      // Non-fatal; the reconcile re-arms every sync until it lands.
      next.repairPending = true;
      logSync(
        "list2",
        `reconcile publish failed (${err instanceof Error ? err.message : String(err)}) — retrying on a later sync`,
      );
    }
  }
  next.list = withLocalTombstones(next.list, queryClient.getQueryData<ListData>(queryKey)?.list);
  return next;
}

/** Query the latest Concord Community List, plaintext-cache-first. */
export function useCommunityList() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const eventStore = useEventStore();
  const queryClient = useQueryClient();

  const queryKey = listQueryKey(user?.pubkey);
  const foldKey = user ? foldKeyOf(user.pubkey) : null;

  // Plaintext-first boot without a signer (a remote signer can take seconds on
  // reopen); falls back to decrypting locally-mirrored fragments once ready.
  useEffect(() => {
    if (!user || !foldKey) return;
    let cancelled = false;
    void (async () => {
      if (queryClient.getQueryData(queryKey)) return;
      // Shared: every mounted instance runs this at boot, and on Android each
      // unshared read carried the whole list across the bridge again.
      const persisted = await readFoldedShared<PersistedList>(foldKey);
      // A read that landed meanwhile is at least as new as the folded copy.
      if (cancelled || queryClient.getQueryData(queryKey)) return;
      if (persisted) {
        logSync("list2", `boot from folded cache: ${persisted.list.entries.length} entry(ies)`);
        queryClient.setQueryData<ListData>(queryKey, { event: persisted.event ?? null, list: persisted.list });
        return;
      }
      if (!user.signer.nip44) return;
      const store = await eventStore;
      const cached = await store.query([{ kinds: [KIND_COMMUNITY_LIST_FRAG], authors: [user.pubkey] }]);
      if (cancelled || cached.length === 0) return;
      // Newest per index, then union — the wire's read discipline.
      const newest = new Map<number, { at: number; id: string; frag: FragList; event: NostrRumor }>();
      const pass = newDecryptPass();
      for (const event of cached) {
        const index = fragIndexOf(event);
        if (index === undefined) continue;
        const frag = await decryptFragment(event, user.signer, user.pubkey, pass);
        if (!frag) continue;
        const prev = newest.get(index);
        const wins = !prev || event.created_at > prev.at || (event.created_at === prev.at && event.id < prev.id);
        if (wins) newest.set(index, { at: event.created_at, id: event.id, frag, event });
      }
      if (cancelled || newest.size === 0) return;
      const indices = [...newest.keys()].sort((a, b) => a - b);
      const list = defragment(indices.map((i) => newest.get(i)!.frag));
      const newestEvent = [...newest.values()].reduce<NostrRumor | null>(
        (a, b) => (a && a.created_at >= b.event.created_at ? a : b.event),
        null,
      );
      if (!queryClient.getQueryData(queryKey)) {
        queryClient.setQueryData<ListData>(queryKey, { event: newestEvent, list });
        // Same guard as setQueryData: a live sync's fresher folded write must win.
        void writeFolded(foldKey, { event: newestEvent, list } satisfies PersistedList);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.pubkey, user?.signer.nip44, eventStore, queryClient]);

  return useQuery<ListData>({
    queryKey,
    enabled: Boolean(user?.signer.nip44),
    // A new fragment from any device reaches NostrSync's self-state stream,
    // which invalidates this key; a mount-driven re-read of every fragment on
    // every relay finds nothing that stream missed. Writes read first anyway.
    staleTime: 10 * 60_000,
    refetchInterval: (query) => (pollsForRepair(query.state.data) ? reconcileSpacingMs(user?.pubkey) : false),
    queryFn: async ({ signal }) => {
      let cached: NostrRumor[] = [];
      try {
        cached = await (await eventStore).query([{
          kinds: [KIND_COMMUNITY_LIST_FRAG],
          authors: [user!.pubkey],
        }]);
      } catch {
        // Wire + folded plaintext remain available when ArmadaDB is not.
      }
      return syncCommunityList(
        nostr,
        user!,
        queryClient,
        signal,
        selfStateRelays(config, user!.pubkey),
        cached,
      );
    },
  });
}

/**
 * Whether the list re-reads on a timer: while a relay that missed the source read
 * is outstanding (the subscription can't detect an EMPTY returning relay). Not while
 * the signer gave nothing for a fragment head, said no or not: each read would put the
 * question to it again, a prompt a minute on most extensions. The user asks again
 * (CommunityListLocked), and a fragment arriving on the stream re-reads. An older
 * edition doesn't stop it: those are held back between reads (`decryptOlderEdition`).
 */
export function pollsForRepair(data: ListData | undefined): boolean {
  return Boolean(data?.repairPending && !data.refused && !data.headUnopened);
}

/** A `join` add refused because the community is already a live membership: nothing was written. */
export class AlreadyMemberError extends Error {
  constructor(
    readonly communityId: string,
    readonly communityName: string,
  ) {
    super(t({ id: "useCommunityList.alreadyMember", defaultMessage: "You're already in {name}." }, { name: communityName }));
    this.name = "AlreadyMemberError";
  }
}

/** A mutation against the list (read-modify-write, deterministic, serialized). */
export type CommunityListAction =
  | {
      type: "add";
      entry: CommunityListEntry;
      /**
       * Settles a pending join (see {@link replayedAddStanding}): nothing is published
       * when a later removal supersedes it or the wire already holds it.
       */
      replay?: boolean;
      /**
       * A join from an invite link or its preview: it never merges into a membership
       * already live. Anyone holding a link can mint a bundle for the same community
       * at a higher epoch, with a root and channel keys of their own, and `add` takes
       * the higher epoch; a Direct Invite is held to `isCatchUpBundle` for the
       * same reason. Stranded recovery and listed-key adoption, which are gated on the
       * member's own fold, add without it.
       */
      join?: boolean;
    }
  | { type: "remove"; communityId: string; removedAt?: number }
  | { type: "exclude"; communityId: string; epoch: number }
  | { type: "refresh-current"; current: JoinMaterial }
  | {
      type: "refresh-channels";
      communityId: string;
      channels: JoinMaterial["channels"];
      /** Channels a rotation cut me out of, with the epoch that did it. */
      cuts?: CommunityListEntry["channel_cuts"];
      /** Merge by channel id rather than replace (`upsertChannelKeys`). */
      upsert?: boolean;
    }
  | { type: "refresh-relays"; communityId: string; relays: string[] }
  | {
      /** A verified `control_wrap` adoption (CORD-04 §3) — see {@link setControlRoot}. */
      type: "set-control-root";
      communityId: string;
      epoch: number;
      controlRootHex: string;
    };

function applyAction(list: CommunityList, action: CommunityListAction): CommunityList {
  switch (action.type) {
    case "add":
      if (action.join && isLive(list, action.entry.community_id)) return list;
      return addToList(list, action.entry);
    case "remove":
      return removeFromList(list, action.communityId, action.removedAt ?? Date.now());
    case "exclude":
      return markExcluded(list, action.communityId, action.epoch);
    case "refresh-current":
      return refreshCurrent(list, action.current);
    case "refresh-channels":
      return refreshChannels(list, action.communityId, action.channels, action.cuts, action.upsert);
    case "refresh-relays":
      return refreshRelays(list, action.communityId, action.relays);
    case "set-control-root":
      return setControlRoot(list, action.communityId, action.epoch, action.controlRootHex);
  }
}

/** Throws why a write built on `read` would be refused; resolves when one may proceed. */
async function assertWritable(read: CommunityListFetchResult, user: NUser, relays: string[]): Promise<void> {
  const { set } = read;
  if (read.unreadable) {
    throw new Error(
      t({ id: "useCommunityList.undecryptable", defaultMessage: "Couldn't read your existing communities (decryption failed); not saving to avoid losing room keys." }),
    );
  }
  // Require a canonical account-state answer (stock only for legacy accounts
  // without one); unanswered rescue relays are left out of the write cohort.
  const canonical = uniqueRelayUrls(relays);
  const requiredFloor = canonical.length > 0 ? canonical : uniqueRelayUrls(RESCUE_RELAYS);
  if (!read.answered.some((url) => requiredFloor.includes(url))) {
    throw new Error(
      t({ id: "useCommunityList.unconfirmed", defaultMessage: "Couldn't confirm your community list on an account-state relay; not saving to avoid overwriting it." }),
    );
  }
  if (set && !set.complete) {
    throw new Error(
      t(
        {
          id: "useCommunityList.incomplete",
          defaultMessage: "Holding {held} of {declared} community-list fragments; try again once the missing ones sync.",
        },
        { held: set.createdAt.size, declared: set.declared },
      ),
    );
  }
  if (!set) {
    // Confirmed empty wire, but local records show prior fragments: relay data loss
    // isn't authority to mint a new fragment 0.
    const persisted = await readFolded<PersistedList>(foldKeyOf(user.pubkey));
    const seeded = await readFolded<boolean>(seedKeyOf(user.pubkey));
    if (persisted?.event || seeded) {
      throw new Error(
        t({ id: "useCommunityList.unreachable", defaultMessage: "Couldn't reach your community list on any relay; not saving to avoid overwriting it." }),
      );
    }
  }
}

/**
 * Read the list as a write would and throw what would refuse it, writing nothing.
 * For actions that publish something only this list can record afterwards (a key roll).
 */
export async function checkCommunityListWritable(
  nostr: NostrLike,
  user: NUser,
  relays: string[],
  seedEvents: Iterable<NostrRumor> = [],
): Promise<void> {
  const read = await fetchCommunityListFragments(nostr, user, relays, undefined, seedEvents);
  await assertWritable(read, user, relays);
}

/** The serialized read/modify/write core (exported for testing the all-sources-failed guard). */
export async function updateCommunityList(
  nostr: NostrLike,
  user: NUser,
  queryClient: QueryClient,
  relays: string[],
  action: CommunityListAction,
  seedEvents: Iterable<NostrRumor> = [],
): Promise<CommunityList> {
  const read = await fetchCommunityListFragments(
    nostr,
    user,
    relays,
    undefined,
    seedEvents,
  );
  await assertWritable(read, user, relays);
  const { set } = read;
  const canonical = uniqueRelayUrls(relays);
  const requiredFloor = canonical.length > 0 ? canonical : uniqueRelayUrls(RESCUE_RELAYS);
  const relayList = set?.list ?? EMPTY_COMMUNITY_LIST;

  // Fold in the local optimistic cache (addressable propagation lags).
  const cached = queryClient.getQueryData<ListData>(listQueryKey(user.pubkey));
  const current = cached ? mergeCommunityLists(cached.list, relayList) : relayList;
  if (action.type === "add" && action.replay) {
    // A removal counts wherever held, but "already written" only counts on the wire.
    const standing = replayedAddStanding(current, action.entry) === "superseded"
      ? "superseded"
      : replayedAddStanding(relayList, action.entry);
    if (standing) {
      logSync("list2", `replayed add ${action.entry.community_id.slice(0, 8)} ${standing} — not publishing`);
      return current;
    }
  }
  if (action.type === "add" && action.join && isLive(current, action.entry.community_id)) {
    logSync("list2", `join ${action.entry.community_id.slice(0, 8)} already held — not merging the link's bundle`);
    const held = current.entries.find((e) => e.community_id === action.entry.community_id);
    throw new AlreadyMemberError(action.entry.community_id, held?.current.name ?? action.entry.current.name);
  }
  // Revisions count against what the wire holds (CORD-02 §8).
  const next = reviseSnapshots(relayList, applyAction(current, action), wireEntry);

  const newest = await publishFragments(
    nostr,
    user,
    next,
    set?.createdAt ?? new Map(),
    set?.readFrags ?? new Map(),
    read.answered,
    read.readFragsByRelay,
  );

  const event = newest ?? set?.newestEvent ?? cached?.event ?? null;
  // Leaves recorded during this write are published by the next sync's reconcile.
  // Keys held locally since this write read the cache: landing over them would put a
  // cut key back, or drop one just adopted, until their own writes came round.
  let stored = withLocalTombstones(next, queryClient.getQueryData<ListData>(listQueryKey(user.pubkey))?.list);
  for (const held of heldLocally.get(user.pubkey) ?? []) if (held !== action) stored = applyAction(stored, held);
  queryClient.setQueryData<ListData>(listQueryKey(user.pubkey), {
    event,
    list: stored,
    repairPending: read.failed.some((url) => requiredFloor.includes(url)),
  });
  void writeFolded(foldKeyOf(user.pubkey), { event, list: stored } satisfies PersistedList);
  void writeFolded(seedKeyOf(user.pubkey), true);
  return stored;
}

/**
 * Replace a list whose wire copy won't decrypt with the one this device holds,
 * from an explicit, confirmed user action only. Every write refuses an unreadable
 * read (`assertWritable`), so without this the list can never be repaired. The
 * held copy is merged with whatever fragments did open; facts only in the
 * unopened ones are lost. Each index ever seen, readable or not, is superseded
 * (indices above the new count are emptied) on every relay that answered.
 */
export async function replaceUnreadableCommunityList(
  nostr: NostrLike,
  user: NUser,
  queryClient: QueryClient,
  relays: string[],
  seedEvents: Iterable<NostrRumor> = [],
): Promise<CommunityList> {
  const read = await fetchCommunityListFragments(nostr, user, relays, undefined, seedEvents);
  if (!read.unreadable) {
    throw new Error(
      t({ id: "useCommunityList.replaceNotNeeded", defaultMessage: "Your community list can be decrypted now, so it was left as it is." }),
    );
  }
  if (read.refused) {
    throw new Error(
      t({ id: "useCommunityList.replaceRefused", defaultMessage: "Your signer declined to decrypt your community list. Allow decryption and try again before replacing it." }),
    );
  }
  const canonical = uniqueRelayUrls(relays);
  const requiredFloor = canonical.length > 0 ? canonical : uniqueRelayUrls(RESCUE_RELAYS);
  if (!read.answered.some((url) => requiredFloor.includes(url))) {
    throw new Error(
      t({ id: "useCommunityList.unconfirmed", defaultMessage: "Couldn't confirm your community list on an account-state relay; not saving to avoid overwriting it." }),
    );
  }
  const held = await heldList(queryClient, user.pubkey, undefined);
  const local = held && !held.decryptFailed ? held.list : EMPTY_COMMUNITY_LIST;
  const next = read.set ? mergeCommunityLists(local, read.set.list) : local;
  if (next.entries.length === 0) {
    throw new Error(
      t({ id: "useCommunityList.replaceEmpty", defaultMessage: "This device doesn't know any communities, so there is nothing to replace your list with." }),
    );
  }
  const floors = new Map(
    [...read.seenCreatedAt].filter(([index]) => index < MAX_DECLARED_FRAGS),
  );
  logSync("list2", `replacing an unreadable list: ${liveEntries(next).length} live entries from this device, ${floors.size} index(es) superseded`);
  // No read bytes and no per-relay map: every fragment goes to every answered relay.
  const newest = await publishFragments(nostr, user, next, floors, new Map(), read.answered);
  const event = newest ?? held?.event ?? null;
  queryClient.setQueryData<ListData>(listQueryKey(user.pubkey), {
    event,
    list: next,
    repairPending: read.failed.some((url) => requiredFloor.includes(url)),
  });
  await writeFolded(foldKeyOf(user.pubkey), { event, list: next } satisfies PersistedList);
  void writeFolded(seedKeyOf(user.pubkey), true);
  return next;
}

/**
 * Leave a community LOCALLY, now: tombstone it in the cached list and folded
 * plaintext. The vault write runs behind it; if it never lands, the next sync's
 * reconcile publishes the tombstone.
 */
export async function removeCommunityLocally(
  queryClient: QueryClient,
  pubkey: string,
  communityId: string,
  removedAt: number,
): Promise<void> {
  const queryKey = listQueryKey(pubkey);
  const persisted = queryClient.getQueryData<ListData>(queryKey)
    ? undefined
    : await readFolded<PersistedList>(foldKeyOf(pubkey));
  const base = queryClient.getQueryData<ListData>(queryKey)
    ?? (persisted ? { event: persisted.event ?? null, list: persisted.list } : undefined);
  if (!base) return;
  const next: ListData = { ...base, list: removeFromList(base.list, communityId, removedAt) };
  queryClient.setQueryData<ListData>(queryKey, next);
  await writeFolded(foldKeyOf(pubkey), { event: next.event, list: next.list } satisfies PersistedList);
  await forgetChannelSecrets(communityId);
}

/** A member who leaves drops every writer and certifier secret it held there (CORD-03 §1), and its history views. */
async function forgetChannelSecrets(communityIdHex: string): Promise<void> {
  await Promise.all([forgetWriterKeys(communityIdHex), forgetHistoryViews(communityIdHex)]).catch(() => undefined);
}

export function useUpdateCommunityList() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const eventStore = useEventStore();
  const queryClient = useQueryClient();
  const removeRailKey = useRemoveRailKey();

  const writeInputs = useStableCallback(async () => {
    if (!user) throw new Error(t({ id: "useCommunityList.notLoggedIn", defaultMessage: "User is not logged in" }));
    if (!user.signer.nip44) throw new Error(t({ id: "useCommunityList.nip44Unsupported", defaultMessage: "NIP-44 encryption not supported by this signer" }));
    // Includes the stock rescue relays, where a partial fan-out may have put the newest copy.
    const relays = selfStateRelays(config, user.pubkey);
    let cached: NostrRumor[] = [];
    try {
      cached = await (await eventStore).query([{
        kinds: [KIND_COMMUNITY_LIST_FRAG],
        authors: [user.pubkey],
      }]);
    } catch {
      // A wire-confirmed RMW can still proceed when local storage is down.
    }
    return { user, relays, cached };
  });
  const checkWritable = useStableCallback(async () => {
    const { user: me, relays, cached } = await writeInputs();
    await checkCommunityListWritable(nostr, me, relays, cached);
  });

  const mutation = useMutation({
    // One queue so back-to-back joins can't interleave RMWs; the key lets the sync
    // reconcile detect a mutation in flight.
    mutationKey: [...LIST_MUTATION_KEY],
    scope: { id: "concord-list" },
    mutationFn: async (action: CommunityListAction) => {
      const { user: me, relays, cached } = await writeInputs();
      return updateCommunityList(nostr, me, queryClient, relays, action, cached);
    },
    onSuccess: (_next, action) => {
      // So a later rejoin doesn't reappear inside its old folder.
      if (action.type === "remove") {
        removeRailKey(`c2:${action.communityId}`);
        void forgetChannelSecrets(action.communityId);
      }
      queryClient.invalidateQueries({ queryKey: ["concord", "list"] });
    },
  });
  const { mutateAsync: writeThrough } = mutation;
  const mutateAsync = useCallback(
    async (action: CommunityListAction): Promise<CommunityList> => {
      // A key adopted or cut is held the moment it is decided, as Vector's local store
      // holds it: the wire write behind it reads every self-state relay first, which took
      // seconds per key and kept a rotator writing under the key it had just severed.
      // A write that fails is published by the next sync's reconcile, which merges this.
      const local = user ? holdLocally(queryClient, user.pubkey, action) : undefined;
      if (!local || !user) return writeThrough(action);
      const pending = heldLocally.get(user.pubkey) ?? heldLocally.set(user.pubkey, new Set()).get(user.pubkey)!;
      pending.add(action);
      void writeThrough(action)
        .catch((e: unknown) => logSync("list2", `held a key locally; its list write failed (${e instanceof Error ? e.message : String(e)}), the next sync republishes`))
        .finally(() => pending.delete(action));
      return local;
    },
    [user, queryClient, writeThrough],
  );
  return useMemo(() => ({ ...mutation, mutateAsync, checkWritable }), [mutation, mutateAsync, checkWritable]);
}

/** {@link replaceUnreadableCommunityList}, queued behind (and ahead of) every other list write. */
export function useReplaceUnreadableCommunityList() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const eventStore = useEventStore();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: [...LIST_MUTATION_KEY],
    scope: { id: "concord-list" },
    mutationFn: async () => {
      if (!user) throw new Error(t({ id: "useCommunityList.notLoggedIn", defaultMessage: "User is not logged in" }));
      if (!user.signer.nip44) throw new Error(t({ id: "useCommunityList.nip44Unsupported", defaultMessage: "NIP-44 encryption not supported by this signer" }));
      let cached: NostrRumor[] = [];
      try {
        cached = await (await eventStore).query([{ kinds: [KIND_COMMUNITY_LIST_FRAG], authors: [user.pubkey] }]);
      } catch {
        // The wire read alone still finds every index to supersede.
      }
      return replaceUnreadableCommunityList(nostr, user, queryClient, selfStateRelays(config, user.pubkey), cached);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["concord", "list"] });
    },
  });
}

/** Key adoptions held locally whose own list write hasn't landed yet, per account. */
const heldLocally = new Map<string, Set<CommunityListAction>>();

/**
 * Apply a key adoption to the cached and persisted list now, or undefined for an action
 * that waits on the wire: only an upsert of channel keys, a cut, or a catch-up adding keys
 * to a membership already held, never a join, a leave or a full replacement.
 */
export function holdLocally(queryClient: QueryClient, pubkey: string, action: CommunityListAction): CommunityList | undefined {
  const keyOnly =
    (action.type === "refresh-channels" && (action.upsert === true || (action.cuts?.length ?? 0) > 0)) ||
    (action.type === "add" && !action.replay && !action.join);
  if (!keyOnly) return undefined;
  const key = listQueryKey(pubkey);
  const cached = queryClient.getQueryData<ListData>(key);
  if (!cached || cached.decryptFailed) return undefined;
  if (action.type === "add" && !isLive(cached.list, action.entry.community_id)) return undefined;
  const list = applyAction(cached.list, action);
  queryClient.setQueryData<ListData>(key, { ...cached, list });
  void writeFolded(foldKeyOf(pubkey), { event: cached.event, list } satisfies PersistedList);
  return list;
}

/** Optimistic pending-join overlays (see pendingJoins.ts), including ones from a previous launch. */
function usePendingJoins(): CommunityListEntry[] {
  const { user } = useCurrentUser();
  const pubkey = user?.pubkey;
  useEffect(() => {
    if (pubkey) void hydratePendingJoins(pubkey);
  }, [pubkey]);
  const snapshot = useCallback(() => pendingJoinEntriesFor(pubkey), [pubkey]);
  return useSyncExternalStore(subscribePendingJoins, snapshot, snapshot);
}

/**
 * The LIVE joined entries less any on the blocklist, without pending joins: what
 * background sync (wire, sweeps, history walk) may touch. A blocked community
 * must not be fetched onto the device at all, not merely hidden.
 */
export function useJoinedCommunities(): CommunityListEntry[] {
  const { data } = useCommunityList();
  const isBlocked = useIsBlocked();
  return useMemo(
    () => (data ? liveEntries(data.list).filter((e) => !isBlocked(e.community_id)) : []),
    [data, isBlocked],
  );
}

/**
 * The LIVE Concord membership entries (tombstoned ones stay in the doc but not
 * here), less any on the blocklist. A blocked membership stays in the doc too,
 * so lifting the block brings it back.
 */
export function useLiveCommunities(): CommunityListEntry[] {
  const { data } = useCommunityList();
  const pending = usePendingJoins();
  const isBlocked = useIsBlocked();
  return useMemo(() => {
    const live = data ? liveEntries(data.list) : [];
    const held = new Set(live.map((e) => e.community_id));
    return [...live, ...pending.filter((e) => !held.has(e.community_id))]
      .filter((e) => !isBlocked(e.community_id));
  }, [data, pending, isBlocked]);
}

/**
 * Rehydrate a {@link Community} for `idHex`, verified against the owner
 * commitment, with app relays unioned in. Stable identity across renders.
 */
export function useCommunity(idHex: string | undefined): Community | undefined {
  const entry = useCommunityEntry(idHex);
  return useMemo(() => (entry ? rehydrateCommunity(entry) : undefined), [entry]);
}

/**
 * The community as the cached list holds it now. A list write lands here before
 * the page re-renders, so a step that follows a rotation reads its key from this.
 */
export function cachedCommunity(queryClient: QueryClient, pubkey: string, idHex: string): Community | undefined {
  const list = queryClient.getQueryData<ListData>(listQueryKey(pubkey))?.list;
  const entry = list && isLive(list, idHex) ? list.entries.find((e) => e.community_id === idHex) : undefined;
  return entry ? rehydrateCommunity(entry) : undefined;
}

/**
 * The raw list entry for a community (to round-trip unknown fields). LIVE
 * memberships only: a tombstoned entry must not mount the page, whose watchers
 * (`useRekeyWatch`, `useStrandedRecovery`) would bump `added_at` and undo the leave.
 */
export function useCommunityEntry(idHex: string | undefined): CommunityListEntry | undefined {
  const { data } = useCommunityList();
  const pending = usePendingJoins();
  const preview = useCommunityPreview(idHex)?.entry;
  return useMemo(() => {
    if (!idHex) return undefined;
    if (data && isLive(data.list, idHex)) {
      return data.list.entries.find((e) => e.community_id === idHex);
    }
    // A pending join resolves like a live entry, checked AFTER the live one; it only
    // exists between a Join click and its chain settling. A preview comes last.
    return pending.find((e) => e.community_id === idHex) ?? preview;
  }, [data, pending, preview, idHex]);
}

/**
 * Whether `idHex` is open only as a preview: no live or pending membership. The
 * page reads it to hold every write and member duty back.
 */
export function useIsPreviewOnly(idHex: string | undefined): boolean {
  const { data } = useCommunityList();
  const pending = usePendingJoins();
  const preview = useCommunityPreview(idHex);
  if (!idHex || !preview) return false;
  if (data && isLive(data.list, idHex)) return false;
  return !pending.some((e) => e.community_id === idHex);
}

/**
 * EXCLUDED (kicked/banned) at the current epoch: the icon stays, read-only
 * until a Refounding re-includes me or I leave.
 */
export function useIsExcluded(idHex: string | undefined): boolean {
  const entry = useCommunityEntry(idHex);
  return useMemo(() => (entry ? isExcluded(entry) : false), [entry]);
}
