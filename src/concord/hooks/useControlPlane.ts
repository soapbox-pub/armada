import { majorityOf, publishDurable } from "@/concord/lib/quorum";
import { withSignerDeadline } from "@/concord/lib/signerDeadline";
import { useNostr } from "@nostrify/react";
import { KvPrefixCache } from "@/lib/db/kvCache";
import { QueryObserver, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { sha256 } from "@noble/hashes/sha2.js";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { flushPersist, recalledFold, rememberFold } from "@/concord/hooks/useDeferredFold";
import {
  activePauseOf,
  controlFoldKey,
  currentControlGroup,
  currentControlWriteGroup,
  foldControlState,
  isCurrentFoldedControl,
  isDissolvedOpened,
  openControlEditions,
  readControlFold,
  pauseHeadOf,
  sealEdition,
  storedControlOf,
  type StoredControl,
  type ActivePause,
  type EntityHead,
  type FoldedControl,
  type FoldedSignal,
} from "@/concord/lib/control";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { requestDutyNow } from "@/concord/lib/dutyNow";
import { historyViewsGeneration, subscribeHistoryViews } from "@/concord/lib/history";
import { channelsView, visibleChannels } from "@/concord/lib/community";
import { bytesToHex, dissolvedGroupKey, editionBinding, grantLocator, hex32 } from "@/concord/lib/derive";
import { markEdition, type AuthorityCitation } from "@/concord/lib/edition";
import { KIND_WRAP } from "@/concord/lib/kinds";
import { markControlPlaneStale, notePlaneWrapsSeen, openPlaneWraps, mergeOpened, sweepControl } from "@/concord/lib/planeSync";
import { countPlane, queryDissolvedGraves, queryPlane, readControlSnapshot, writeOpened } from "@/concord/lib/rumorStore";
import { prioritizeFold, readFolded, readFoldedShared, writeFolded } from "@/lib/foldedCache";
import { STORE_READ } from "@/lib/storeQuery";
import { AUTHORITY_VSKS, rosterActivated } from "@/concord/lib/roster";
import { openWrap, type OpenedEvent, type StreamSigner } from "@/concord/lib/stream";
import type { NostrRumor } from "@/lib/nostrRumor";
import type { Channel, Community } from "@/concord/lib/types";
import { logSync } from "@/lib/syncLog";
import { emitWireScopes, onWireScopes } from "@/wire/bus";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { t } from "@/i18n";

/**
 * The community's Control Plane, read from the opened-event store (wraps are
 * decrypted once at ingest). Holds no sockets and runs no poll: live editions
 * arrive via the wire's `c2ctl` sub, which rings `c2ctl:<idHex>`; unopened
 * communities catch up via {@link syncControlPlane}. The only network here is a
 * single on-open catch-up sweep via {@link sweepControl}. `active` gates that
 * sweep, not the local read.
 */
interface ControlSeedEntry {
  refs: number;
  teardown: () => void;
}

/**
 * One refcounted store-seed per (queryClient, community, epochSig).
 * WeakMap-keyed so test clients never share runners.
 */
const controlSeedRegistries = new WeakMap<QueryClient, Map<string, ControlSeedEntry>>();

function acquireControlSeed(
  queryClient: QueryClient,
  community: Community,
  epochSig: string,
  queryKey: readonly unknown[],
): () => void {
  let registry = controlSeedRegistries.get(queryClient);
  if (!registry) {
    registry = new Map();
    controlSeedRegistries.set(queryClient, registry);
  }
  const key = `${community.idHex}|${epochSig}`;
  const existing = registry.get(key);
  if (existing) {
    existing.refs++;
    return () => releaseControlSeed(registry, key);
  }

  let cancelled = false;
  const seed = async (merge: boolean) => {
    if (!merge && (queryClient.getQueryData<OpenedEvent[]>(queryKey)?.length ?? 0) > 0) return;
    const cached = await queryPlane(community.idHex, "control");
    if (cancelled) return;
    logSync(
      "control",
      `${community.idHex.slice(0, 8)} store seed${merge ? " (bus re-seed)" : ""}: ${cached.length} opened edition(s)`,
    );
    if (cached.length === 0) return;
    // Rows that arrived during the read (a sweep's, with their seals) keep their copies.
    queryClient.setQueryData<OpenedEvent[]>(queryKey, (old) =>
      merge ? mergeOpened(old ?? [], cached) : old && old.length > 0 ? mergeOpened(cached, old) : cached,
    );
  };
  void seed(false);
  const scope = `c2ctl:${community.idHex}`;
  const unsubscribe = onWireScopes((scopes) => {
    if (scopes.has(scope)) void seed(true);
  });
  registry.set(key, {
    refs: 1,
    teardown: () => {
      cancelled = true;
      unsubscribe();
    },
  });
  return () => releaseControlSeed(registry, key);
}

function releaseControlSeed(registry: Map<string, ControlSeedEntry>, key: string): void {
  const entry = registry.get(key);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    entry.teardown();
    registry.delete(key);
  }
}

export function useControlEvents(community: Community | undefined, active = true) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();

  const cidHex = community?.idHex ?? null;
  const epochSig = community?.heldRoots.map((r) => r.epoch.toString()).join(",") ?? "";
  const queryKey = ["concord", "control", cidHex, epochSig] as const;

  // Seed from the opened-event cache and re-seed on the `c2ctl:<id>` bus (the only
  // wake-up for an inactive rail button). Refcounted to ONE runner per key, since
  // ~20 copies of this hook mount per open community.
  useEffect(() => {
    if (!community) return;
    return acquireControlSeed(queryClient, community, epochSig, queryKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cidHex, epochSig, queryClient]);

  // On-open catch-up: ONE shared, single-flight, cursor-gated sweep when the
  // community becomes active, so editions missed while the live sub was down
  // surface promptly. Results wake the seed effect via `c2ctl:<id>`.
  useEffect(() => {
    if (!community || !active) return;
    let cancelled = false;
    void sweepControl(nostr, community, {
      onFresh: (fresh) => {
        if (cancelled || fresh.length === 0) return;
        queryClient.setQueryData<OpenedEvent[]>(queryKey, (old) => mergeOpened(old ?? [], fresh));
      },
    }).catch(() => {
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nostr, cidHex, epochSig, active]);

  return useQuery<OpenedEvent[]>({
    queryKey,
    ...STORE_READ,
    enabled: Boolean(community) && active,
    // Push-updated, so staleness refetches would only re-read the same rows (and
    // schedule a timer per mounted observer).
    staleTime: Infinity,
    queryFn: async () => {
      const stored = await queryPlane(community!.idHex, "control");
      const prev = queryClient.getQueryData<OpenedEvent[]>(queryKey) ?? [];
      return mergeOpened(prev, stored);
    },
  });
}

/**
 * Per-entity high-water floors (CORD-04 §1), one map per (community, epoch).
 * Shared across all fold instances so they agree on floors and hence on one
 * memoized fold. Keyed by epoch so a rekey re-baselines against the new
 * compacted snapshot.
 */
const foldFloors = new Map<string, Map<string, EntityHead>>();
/** What each community's last fold settled on, for a head the next one finds withheld (see `StoredControl`). */
const foldStored = new Map<string, StoredControl>();
/** The same, kept across restarts (Vector persists it): a withheld head or an aged-out Ban must not be forgotten. */
const storedCache = new KvPrefixCache<string>({ prefix: "c2stored:" });
void storedCache.ready().catch(() => undefined);

function encodeStored(stored: StoredControl): string {
  const rest: StoredControl = { ...stored, banned: [...(stored.banned ?? [])] };
  delete rest.heldChannels;
  return JSON.stringify(rest, (_k, v) => (typeof v === "bigint" ? { $big: v.toString() } : v));
}

function decodeStored(raw: string | undefined): StoredControl | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw, (_k, v) => (v && typeof v === "object" && typeof v.$big === "string" ? BigInt(v.$big) : v)) as StoredControl;
  } catch {
    return undefined;
  }
}

/** The stored state a community's next fold carries: this session's, else what the last run kept. */
function storedFor(idHex: string): StoredControl | undefined {
  const held = foldStored.get(idHex);
  if (held) return held;
  const kept = decodeStored(storedCache.get(idHex));
  if (kept) foldStored.set(idHex, kept);
  return kept;
}

/**
 * Advance the floors past a fold: a head above its floor raises it, and one the
 * fold stepped down to after refusing the held head lowers it (Vector `rebase`).
 */
function advanceFloors(community: Community, floorHeads: Map<string, EntityHead>, folded: FoldedControl): void {
  const authority = (h: EntityHead | undefined) => h?.vsk !== undefined && AUTHORITY_VSKS.has(h.vsk);
  for (const [eid, head] of folded.heads) {
    const prior = floorHeads.get(eid);
    // The Roster's floor keeps its row against another family's, and takes one (Vector `community_edition_heads`).
    if (authority(prior) && !authority(head)) continue;
    if (!prior || head.version > prior.version || head.rebased || (authority(head) && prior.vsk !== undefined && !authority(prior))) floorHeads.set(eid, head);
  }
  const stored = storedControlOf(folded, storedFor(community.idHex));
  if (!stored) return;
  foldStored.set(community.idHex, stored);
  // Written only when it changed: on Android every KV write crosses the bridge.
  const encoded = encodeStored(stored);
  if (storedCache.get(community.idHex) !== encoded) storedCache.set(community.idHex, encoded);
}

/**
 * The floor map for the community's current epoch. Creating one drops the
 * community's older epochs: a rekey re-baselines, so their floors are dead.
 */
function floorsFor(community: Community): Map<string, EntityHead> {
  const floorKey = `${community.idHex}@${community.rootEpoch}`;
  let floorHeads = foldFloors.get(floorKey);
  if (floorHeads) return floorHeads;
  const prefix = `${community.idHex}@`;
  for (const k of foldFloors.keys()) {
    if (k.startsWith(prefix) && BigInt(k.slice(prefix.length)) < community.rootEpoch) foldFloors.delete(k);
  }
  floorHeads = new Map();
  foldFloors.set(floorKey, floorHeads);
  return floorHeads;
}

/** Which build folded a snapshot: a fold made by other code is not trusted to be this code's. */
const FOLD_BUILD = import.meta.env.COMMIT_SHA_FULL || "dev";

/**
 * A fold's {@link FoldedControl.storeMark}: set only when every event came from the
 * store (a sweep's fresh copies carry their wrap), so the events ARE the stored rows
 * and their count says which.
 */
function storeMarkOf(community: Community, events: readonly OpenedEvent[]): string | undefined {
  for (const e of events) if (e.wrapId !== undefined) return undefined;
  return markOf(community, events.length);
}

/** What of a community its fold reads, besides the plane. */
function foldInputsOf(community: Community): string {
  const parts = [community.owner, community.rootEpoch.toString()];
  for (const c of community.privateChannels) parts.push(`${bytesToHex(c.id)}@${c.epoch}`);
  parts.push("|");
  for (const r of community.heldRoots) parts.push(`${r.epoch}:${bytesToHex(r.key)}`);
  return parts.join(" ");
}

/** The build, the community's inputs to a fold, and the stored plane's size. */
function markOf(community: Community, count: number): string {
  const parts = [FOLD_BUILD, community.owner, community.rootEpoch.toString(), String(count)];
  for (const c of community.privateChannels) parts.push(`${bytesToHex(c.id)}@${c.epoch}`);
  return bytesToHex(sha256(new TextEncoder().encode(parts.join(" "))));
}

/**
 * Whether folding the stored plane again would give `folded`: it was folded from
 * exactly the store's rows, by this build, and the store holds no other. The plane
 * only grows (editions are regular events, removed by nothing but a purge), so the
 * count names the rows. A fold that left anything `incomplete` is redone, since its
 * fold is what asks the next sweep to re-read.
 */
async function storeCoveredBy(community: Community, folded: FoldedControl | undefined): Promise<boolean> {
  if (!folded?.storeMark || folded.incomplete.length > 0) return false;
  try {
    const count = await countPlane(community.idHex, "control");
    return count !== undefined && folded.storeMark === markOf(community, count);
  } catch {
    return false;
  }
}

/** Forget every floor map and cached live pause (decrypted control state). Logout. */
export function clearControlPlaneMemory(): void {
  for (const entry of [...liveFoldEntries]) entry.purge();
  foldFloors.clear();
  foldStored.clear();
  livePauseCache.clear();
  livePauseFolds.clear();
}

/**
 * The last fold per shared opened-events array, so instances 2..N reuse it. Keyed also by
 * the community's keys: a Private Channel key arriving later opens its sealed creator.
 */
const foldByInputs = new WeakMap<
  OpenedEvent[],
  { idHex: string; inputs: string; snapIds: string[] | undefined; folded: FoldedControl }
>();

/** Entries not yet stopped, so a logout can drop the decrypted folds they hold. */
const liveFoldEntries = new Set<ControlFoldEntry>();
/**
 * Clients a logout purged. A holder still mounted would otherwise re-fold from the
 * query cache's decrypted events and persist into the purged store; the page
 * reloads after a final logout, so nothing folds for these again.
 */
const purgedClients = new WeakSet<QueryClient>();

/** What {@link useControlFold} hands its callers. */
export interface ControlFoldState {
  data: FoldedControl | undefined;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

const FOLD_DEADLINE_MS = 250;

/**
 * One Control fold per community, shared by every caller. Each `useControlFold`
 * used to mount its own two queries, seed, sweep and deferred fold, and a community
 * page holds dozens: their bookkeeping, not the fold, was most of a render. Holders
 * subscribe; the entry runs while any holds it and stops with the last.
 */
class ControlFoldEntry {
  private holders = 0;
  private active = 0;
  private running = false;
  /** Logged out: holds nothing, folds nothing, persists nothing. */
  private purged = false;
  private stopSeed?: () => void;
  /** The stored plane has been read into the events since the seed: until then a fold would see only a sweep's rows. */
  private storeRead = false;
  private deciding?: Promise<void>;
  private stopRing?: () => void;
  private stopSnapshotBus?: () => void;
  private stopEvents?: () => void;
  private stopSnap?: () => void;
  private readonly events: QueryObserver<OpenedEvent[]>;
  private readonly snapshot: QueryObserver<string[]>;
  private live: FoldedControl | undefined;
  private restored: FoldedControl | undefined;
  private deadline: number | undefined;
  private pending: (() => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private state: ControlFoldState;
  private teardownTimer: ReturnType<typeof setTimeout> | undefined;
  readonly foldKey: string;
  private readonly refounded: boolean;

  constructor(
    private readonly queryClient: QueryClient,
    private community: Community,
    readonly epochSig: string,
    private readonly onEmpty: () => void,
  ) {
    this.foldKey = controlFoldKey(community.idHex);
    this.refounded = community.rootEpoch > 0n;
    const eventsKey = ["concord", "control", community.idHex, epochSig] as const;
    this.events = new QueryObserver<OpenedEvent[]>(queryClient, {
      queryKey: eventsKey,
      ...STORE_READ,
      enabled: false,
      staleTime: Infinity,
      queryFn: async () => {
        const stored = await queryPlane(this.community.idHex, "control");
        const prev = queryClient.getQueryData<OpenedEvent[]>(eventsKey) ?? [];
        return mergeOpened(prev, stored);
      },
    });
    const curPk = currentControlGroup(community).pk;
    const snapKey = ["concord", "control-snapshot", community.idHex, curPk] as const;
    this.snapshot = new QueryObserver<string[]>(queryClient, {
      queryKey: snapKey,
      ...STORE_READ,
      enabled: false,
      staleTime: Infinity,
      queryFn: async () => [...((await readControlSnapshot(community.idHex, curPk)) ?? [])],
    });
    this.restored = recalledFold<FoldedControl>(this.foldKey);
    this.state = this.snapshotState();
    liveFoldEntries.add(this);
  }

  /** Hold this entry; `active` as `useControlEvents` takes it (catch-up sweep, store read). */
  acquire(active: boolean, nostr: Parameters<typeof sweepControl>[0]): () => void {
    if (this.purged) return () => undefined;
    clearTimeout(this.teardownTimer);
    // A holder re-acquiring before the teardown ran finds it still running.
    if (this.holders++ === 0 && !this.running) this.start();
    if (active && this.active++ === 0) this.setActive(true);
    if (active) {
      void sweepControl(nostr, this.community, {
        onFresh: (fresh) => {
          if (fresh.length === 0 || this.holders === 0) return;
          this.seed();
          this.queryClient.setQueryData<OpenedEvent[]>(this.events.options.queryKey, (old) => mergeOpened(old ?? [], fresh));
        },
      }).catch(() => undefined);
    }
    return () => {
      if (active && --this.active === 0) this.setActive(false);
      if (--this.holders === 0) {
        // A remount in the same tick (a route change, StrictMode) keeps it running.
        this.teardownTimer = setTimeout(() => {
          if (this.holders === 0) this.stop();
        }, 0);
      }
    };
  }

  /** A holder's view of the community; a change in what the fold reads re-folds. */
  update(community: Community): void {
    const prev = this.community;
    if (prev === community) return;
    this.community = community;
    if (prev.privateChannels !== community.privateChannels || prev.owner !== community.owner || prev.heldRoots !== community.heldRoots) {
      // A re-read list rebuilds every community with equal arrays; only a real change needs the plane.
      if (foldInputsOf(prev) !== foldInputsOf(community)) this.seed();
      this.schedule();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): ControlFoldState => this.state;

  /** Stable, as React Query's is: callers list it in effect dependencies. */
  refetch = (): Promise<unknown> => {
    this.seed();
    return this.events.refetch();
  };

  /** Drop the fold and stop, for a logout; holders see no data from then on. */
  purge(): void {
    this.purged = true;
    purgedClients.add(this.queryClient);
    clearTimeout(this.teardownTimer);
    this.live = this.restored = undefined;
    this.stop();
    this.publish();
  }

  private start(): void {
    this.running = true;
    this.stopEvents = this.events.subscribe(() => this.schedule());
    this.stopSnap = this.snapshot.subscribe(() => this.schedule());
    if (this.refounded) {
      const scope = `c2ctl:${this.community.idHex}`;
      const snapKey = this.snapshot.options.queryKey;
      this.stopSnapshotBus = onWireScopes((scopes) => {
        if (scopes.has(scope)) void this.queryClient.invalidateQueries({ queryKey: snapKey });
      });
    }
    const scope = `c2ctl:${this.community.idHex}`;
    this.stopRing = onWireScopes((scopes) => {
      if (scopes.has(scope)) this.seed();
    });
    this.deciding ??= this.seedUnlessCovered();
    this.schedule();
  }

  /**
   * Read the stored plane into the fold, unless the snapshot already is its fold. A
   * rail button holds every community at boot, and folding each one's whole plane
   * there read MBs through the bridge to recompute what the snapshot held.
   */
  private async seedUnlessCovered(): Promise<void> {
    if (this.restored === undefined) {
      const v = await readFoldedShared<FoldedControl>(this.foldKey);
      if (this.purged || !this.running) return;
      if (v !== undefined && isCurrentFoldedControl(v) && this.restored === undefined) {
        this.restored = v;
        this.publish();
      }
    }
    if (this.stopSeed) return;
    const restored = this.restored;
    const covered = await storeCoveredBy(this.community, restored);
    if (this.purged || !this.running || this.stopSeed) return;
    if (!covered || restored === undefined) return this.seed();
    // What the skipped fold would have left behind: its heads as the floors, its stored state.
    advanceFloors(this.community, floorsFor(this.community), restored);
  }

  /** Read the stored plane into the fold and keep it read; once per run. */
  private seed(): void {
    if (this.stopSeed || !this.running || this.purged) return;
    this.stopSeed = acquireControlSeed(this.queryClient, this.community, this.epochSig, this.events.options.queryKey);
    if (this.active > 0) this.events.setOptions({ ...this.events.options, enabled: true });
    const stopped = this.stopSeed;
    void this.events.refetch().finally(() => {
      if (this.stopSeed !== stopped) return;
      this.storeRead = true;
      this.schedule();
    });
  }

  private stop(): void {
    this.running = false;
    liveFoldEntries.delete(this);
    this.stopSeed?.();
    this.stopRing?.();
    this.stopEvents?.();
    this.stopSnap?.();
    this.stopSnapshotBus?.();
    this.stopSeed = this.stopRing = this.stopEvents = this.stopSnap = this.stopSnapshotBus = undefined;
    this.storeRead = false;
    this.deciding = undefined;
    this.cancelPending();
    if (!this.purged) flushPersist(this.foldKey);
    this.onEmpty();
  }

  private setActive(on: boolean): void {
    // An open community's snapshot is what its page paints from.
    if (on && this.restored === undefined) prioritizeFold(this.foldKey);
    // Read once seeded; a covering snapshot is the fold until the plane moves.
    this.events.setOptions({ ...this.events.options, enabled: on && this.stopSeed !== undefined });
    this.snapshot.setOptions({ ...this.snapshot.options, enabled: on && this.refounded });
    this.publish();
  }

  private cancelPending(): void {
    this.pending?.();
    this.pending = undefined;
  }

  /** Fold after paint, never later than a deadline a burst can't move, at once when nothing is shown. */
  private schedule(): void {
    this.publish();
    if (this.pending || this.purged) return;
    const run = () => {
      this.pending = undefined;
      this.deadline = undefined;
      const folded = this.fold();
      if (folded !== undefined && folded !== this.live) {
        this.live = folded;
        rememberFold(this.foldKey, folded);
      }
      this.publish();
    };
    if (this.live === undefined && this.restored === undefined) {
      const t = setTimeout(run, 0);
      this.pending = () => clearTimeout(t);
      return;
    }
    const now = Date.now();
    this.deadline ??= now + FOLD_DEADLINE_MS;
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(run, { timeout: Math.max(0, this.deadline - now) });
      this.pending = () => cancelIdleCallback(handle);
    } else {
      const t = setTimeout(run, 0);
      this.pending = () => clearTimeout(t);
    }
  }

  private fold(): FoldedControl | undefined {
    const community = this.community;
    const events = this.events.getCurrentResult().data;
    const snapIds = this.snapshot.getCurrentResult().data;
    if (!events || !this.storeRead) return undefined;
    // A Refounded community anchors on its snapshot; wait for it rather than
    // folding twice with disagreeing outranking.
    if (this.refounded && !snapIds) return undefined;
    // Fold whatever has arrived: the plane is procedural, and waiting for "proven
    // complete" would be a lockup switch anyone could trigger by inflating it. The
    // defenses are monotonic per-entity floors and `incomplete` (which the
    // Refounding path aborts on).
    const shared = foldByInputs.get(events);
    const inputs = foldInputsOf(community);
    if (shared && shared.idHex === community.idHex && shared.inputs === inputs && shared.snapIds === snapIds) {
      return shared.folded;
    }
    const floorHeads = floorsFor(community);
    const editions = openControlEditions(events);
    const snapshotIds = this.refounded && snapIds ? new Set(snapIds) : undefined;
    const base = foldControlState(editions, community.id, community.owner, floorHeads, snapshotIds, {
      ...storedFor(community.idHex),
      heldChannels: community.privateChannels,
    });
    const storeMark = storeMarkOf(community, events);
    const folded = storeMark ? { ...base, storeMark } : base;
    advanceFloors(community, floorHeads, folded);
    foldByInputs.set(events, { idHex: community.idHex, inputs, snapIds, folded });
    // A floored entity the served editions can't account for means an edition below
    // the delta floor never arrived; drop floors so the next sweep re-asks in full.
    if (folded.incomplete.length > 0) markControlPlaneStale(community);
    logSync(
      "fold",
      `${community.idHex.slice(0, 8)}: ${events.length} opened → ${editions.length} edition(s); name=${folded.metadata?.name ?? "∅"} icon=${folded.metadata?.icon ? "yes" : "no"} channels=${folded.channels.size} banned=${folded.banned.size} heads=${folded.heads.size}`,
    );
    return folded;
  }

  private snapshotState(): ControlFoldState {
    const r = this.events.getCurrentResult();
    return {
      data: this.live ?? this.restored,
      isLoading: r.isLoading,
      isFetching: r.isFetching,
      refetch: this.refetch,
    };
  }

  private publish(): void {
    const next = this.snapshotState();
    const prev = this.state;
    if (prev.data === next.data && prev.isLoading === next.isLoading && prev.isFetching === next.isFetching) return;
    this.state = next;
    for (const l of [...this.listeners]) l();
  }
}

/** Live entries per query client (tests each have their own), by community and held epochs. */
const controlFoldEntries = new WeakMap<QueryClient, Map<string, ControlFoldEntry>>();

function controlFoldEntry(queryClient: QueryClient, community: Community): ControlFoldEntry {
  let entries = controlFoldEntries.get(queryClient);
  if (!entries) controlFoldEntries.set(queryClient, (entries = new Map()));
  const epochSig = community.heldRoots.map((r) => r.epoch.toString()).join(",");
  const key = `${community.idHex}|${community.rootEpoch}|${epochSig}`;
  let entry = entries.get(key);
  if (!entry) {
    const map = entries;
    const created: ControlFoldEntry = new ControlFoldEntry(queryClient, community, epochSig, () => {
      if (map.get(key) === created) map.delete(key);
    });
    entry = created;
    entries.set(key, entry);
  }
  return entry;
}

const NO_FOLD: ControlFoldState = Object.freeze({
  data: undefined,
  isLoading: false,
  isFetching: false,
  refetch: () => Promise.resolve(undefined),
});
const noSubscribe = () => () => undefined;
const noFold = () => NO_FOLD;

/**
 * The Control Plane replayed into current state (roster, metadata, channels,
 * banlist, registries). Folded off the render path with a persisted snapshot,
 * once per community however many callers hold it (see {@link ControlFoldEntry}).
 */
export function useControlFold(community: Community | undefined, active = true): ControlFoldState {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const entry = community && !purgedClients.has(queryClient) ? controlFoldEntry(queryClient, community) : undefined;
  useEffect(() => {
    if (community) entry?.update(community);
  });
  useEffect(() => entry?.acquire(active, nostr), [entry, active, nostr]);
  const subscribe = entry?.subscribe ?? noSubscribe;
  const get = entry?.get ?? noFold;
  const data = useSyncExternalStore(subscribe, () => get().data, () => get().data);
  // Fetch state re-renders only a caller that reads it, as React Query's tracked
  // results did: most callers read `data` alone, and a sweep flips it twice.
  // Per field: a caller reading `isLoading` alone mustn't re-render on every refetch.
  const tracks = useRef({ loading: false, fetching: false });
  const statusOf = () => {
    const { loading, fetching } = tracks.current;
    return `${loading && get().isLoading ? 1 : 0}${fetching && get().isFetching ? 1 : 0}`;
  };
  useSyncExternalStore(subscribe, statusOf, statusOf);
  return {
    data,
    get isLoading() {
      tracks.current.loading = true;
      return get().isLoading;
    },
    get isFetching() {
      tracks.current.fetching = true;
      return get().isFetching;
    },
    refetch: get().refetch,
  };
}

/**
 * Per-community control-plane revision, bumped by the `c2ctl:<id>` bus, so
 * {@link readLivePause} re-folds only communities whose plane changed.
 */
const controlPlaneRev = new Map<string, number>();
/** The last pause head folded per community, with the revision it came from. */
const livePauseCache = new Map<string, { rev: number; epoch: bigint; head: FoldedSignal | undefined }>();
let pauseBusWired = false;

function wirePauseBus(): void {
  if (pauseBusWired) return;
  pauseBusWired = true;
  onWireScopes((scopes) => {
    for (const s of scopes) {
      if (!s.startsWith("c2ctl:")) continue;
      const idHex = s.slice("c2ctl:".length);
      controlPlaneRev.set(idHex, (controlPlaneRev.get(idHex) ?? 0) + 1);
    }
  });
}

/**
 * The CURRENT pause (CORD-04 §8) for a possibly-unopened community. The persisted
 * fold may be hours stale for a background community, so this folds the store's
 * editions directly — as {@link useControlFold} does, since this gates the chat
 * wire and push:
 *
 *   - anchored on the compaction snapshot for a Refounded community; without it,
 *     fail OPEN ("not paused") — a wrongly-frozen room costs more than bandwidth;
 *   - floored by (and RAISING) the shared per-entity high-water marks, so a stale
 *     `paused: true` can't re-freeze the room after a lift.
 *
 * Cached on the community's control-plane revision.
 */
export async function readLivePause(community: Community, nowSec: number): Promise<ActivePause | undefined> {
  wirePauseBus();
  const rev = controlPlaneRev.get(community.idHex) ?? 0;
  const cached = livePauseCache.get(community.idHex);
  if (cached && cached.rev === rev && cached.epoch === community.rootEpoch) {
    return activePauseOf(cached.head, nowSec);
  }

  const refounded = community.rootEpoch > 0n;
  const snapIds = refounded
    ? await readControlSnapshot(community.idHex, currentControlGroup(community).pk)
    : undefined;
  if (refounded && !snapIds) return undefined; // fail open — see above

  // First read this session: the persisted fold, when it is the store's fold.
  if (!livePauseFolds.has(community.idHex)) {
    const snapshot = await readControlFold(community.idHex);
    if (snapshot && (await storeCoveredBy(community, snapshot))) {
      advanceFloors(community, floorsFor(community), snapshot);
      const head = pauseHeadOf(snapshot);
      livePauseCache.set(community.idHex, { rev, epoch: community.rootEpoch, head });
      return activePauseOf(head, nowSec);
    }
  }
  const stored = await queryPlane(community.idHex, "control");

  const floorHeads = floorsFor(community);
  // The revision moves on every Control ring, a sweep's included, and at boot that
  // re-folded each community's whole plane several times over. Nothing the fold reads
  // having changed, its head can't have either.
  const prior = livePauseFolds.get(community.idHex);
  if (prior && prior.sig === (await pauseFoldSig(community, stored, floorHeads, snapIds))) {
    livePauseCache.set(community.idHex, { rev, epoch: community.rootEpoch, head: prior.head });
    return activePauseOf(prior.head, nowSec);
  }
  const folded = foldControlState(
    openControlEditions(stored),
    community.id,
    community.owner,
    floorHeads,
    snapIds ? new Set(snapIds) : undefined,
    { ...storedFor(community.idHex), heldChannels: community.privateChannels },
  );
  advanceFloors(community, floorHeads, folded);

  const head = pauseHeadOf(folded);
  livePauseCache.set(community.idHex, { rev, epoch: community.rootEpoch, head });
  // Signed after the fold moved the floors and stored state, so an unchanged next read matches.
  livePauseFolds.set(community.idHex, { sig: await pauseFoldSig(community, stored, floorHeads, snapIds), head });
  return activePauseOf(head, nowSec);
}

/** The last live-pause fold per community, by a signature of everything it read. */
const livePauseFolds = new Map<string, { sig: string; head: FoldedSignal | undefined }>();

/**
 * Every input {@link readLivePause}'s fold reads, digested. SHA-256, not a checksum:
 * anyone holding the Control Plane writes editions, and a collision would keep a stale head.
 */
async function pauseFoldSig(
  community: Community,
  stored: readonly { rumorId: string }[],
  floorHeads: ReadonlyMap<string, EntityHead>,
  snapIds: ReadonlySet<string> | undefined,
): Promise<string> {
  const parts: string[] = [community.owner, community.rootEpoch.toString(), snapIds ? [...snapIds].join(",") : "-"];
  for (const r of stored) parts.push(r.rumorId);
  parts.push("|");
  for (const [eid, h] of floorHeads) parts.push(`${eid}:${h.version}:${h.rumorId ?? ""}:${h.rebased ? 1 : 0}:${h.vsk ?? ""}`);
  parts.push("|");
  for (const c of community.privateChannels) parts.push(`${bytesToHex(c.id)}@${c.epoch}`);
  const extras = storedFor(community.idHex);
  parts.push(extras ? encodeStored(extras) : "-");
  const bytes = new TextEncoder().encode(parts.join(" "));
  const subtle = typeof crypto !== "undefined" ? crypto.subtle : undefined;
  return bytesToHex(subtle ? new Uint8Array(await subtle.digest("SHA-256", bytes)) : sha256(bytes));
}

const controlWrites = new Map<string, Promise<unknown>>();

/**
 * Run one Control write at a time per community, as Vector's `follow_lock` does. A
 * writer plans on {@link foldStoredControl} inside it, which holds every edition this
 * device published before it: the rendered fold lags its own publishes, and a write
 * planned on it chains from a superseded head and forks against the one before.
 */
export function withControlWrite<T>(communityIdHex: string, run: () => Promise<T>): Promise<T> {
  const prev = controlWrites.get(communityIdHex) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(run);
  const settled = next.catch(() => undefined);
  controlWrites.set(communityIdHex, settled);
  void settled.then(() => {
    if (controlWrites.get(communityIdHex) === settled) controlWrites.delete(communityIdHex);
  });
  return next;
}

/** The Control Plane as this device stores it, folded; for a writer that knows the store holds it all. */
export async function foldStoredControl(community: Community): Promise<FoldedControl> {
  const refounded = community.rootEpoch > 0n;
  const snapIds = refounded ? await readControlSnapshot(community.idHex, currentControlGroup(community).pk) : undefined;
  return foldControlState(
    openControlEditions(await queryPlane(community.idHex, "control")),
    community.id,
    community.owner,
    floorsFor(community),
    snapIds ? new Set(snapIds) : undefined,
    { ...storedFor(community.idHex), heldChannels: community.privateChannels },
  );
}

/**
 * The Control Plane read whole from the relays again and folded (Vector `fetch_control_plane_whole`),
 * for a reduction that must seal what it reduces (CORD-04 §9): undefined when fewer than a majority
 * of relays answered to the end or the read was cut short.
 * `served` is every edition read, and each decided head's predecessor.
 */
export async function readControlWhole(nostr: Parameters<typeof sweepControl>[0], community: Community): Promise<{ folded: FoldedControl; served: Set<string> } | undefined> {
  let reached = 0;
  let short = false;
  const majority = majorityOf(community.relays.length);
  // A majority read to the end is what this accepts, so it settles on one: waiting out a
  // relay that never answers held a role revoke for its ~30 s timeout.
  let enough: () => void = () => undefined;
  const majorityIn = new Promise<void>((resolve) => (enough = resolve));
  const onReached = () => {
    if (++reached >= majority) enough();
  };
  try {
    await Promise.race([
      sweepControl(nostr, community, { exhaustive: true, onReached, onTruncated: () => void (short = true) }),
      majorityIn,
    ]);
  } catch {
    return undefined;
  }
  if (short || reached < majority) return undefined;
  const refounded = community.rootEpoch > 0n;
  const snapIds = refounded ? await readControlSnapshot(community.idHex, currentControlGroup(community).pk) : undefined;
  if (refounded && !snapIds) return undefined;
  const editions = openControlEditions(await queryPlane(community.idHex, "control"));
  const floorHeads = floorsFor(community);
  const folded = foldControlState(editions, community.id, community.owner, floorHeads, snapIds ? new Set(snapIds) : undefined, {
    ...storedFor(community.idHex),
    heldChannels: community.privateChannels,
  });
  advanceFloors(community, floorHeads, folded);
  const decided = new Set([...folded.headEditions.values()].map((e) => bytesToHex(e.rumorId)));
  const served = new Set(editions.map((e) => bytesToHex(e.selfHash)));
  for (const e of editions) if (decided.has(bytesToHex(e.rumorId)) && e.prevHash) served.add(bytesToHex(e.prevHash));
  return { folded, served };
}

/** The channels the member can read, assembled from the fold + held keys. */
export function useChannels(community: Community | undefined, active = true): Channel[] {
  const { data: folded } = useControlFold(community, active);
  const { user } = useCurrentUser();
  const viewer = user?.pubkey;
  // Read-only history epochs join a Channel's streams as they land (CORD-03 §5).
  const history = useSyncExternalStore(subscribeHistoryViews, historyViewsGeneration);
  return useMemo(
    () => (community ? visibleChannels(channelsView(community, folded), folded, viewer) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [community, folded, viewer, history],
  );
}

/** Persisted-forever marker for a community we have seen a valid tombstone for. */
const dissolvedKey = (idHex: string) => `concord2-dissolved:${idHex}`;

/**
 * Session memo of known-dissolved communities (idHex → tombstone ms), so a
 * remount answers synchronously.
 */
const dissolvedMemo = new Map<string, number>();
/** Communities {@link dissolvedAt} found no tombstone for, this session. */
const aliveMemo = new Set<string>();

/** Record a community as dissolved. Terminal and one-way (CORD-02 §9): never cleared. */
async function rememberDissolved(idHex: string, atMs: number): Promise<void> {
  if (dissolvedMemo.get(idHex) === atMs) return;
  dissolvedMemo.set(idHex, atMs);
  await writeFolded(dissolvedKey(idHex), atMs);
}

/** Test seam: forget the session memo, leaving only the persisted verdict. */
export function _forgetDissolvedMemoForTests(): void {
  dissolvedMemo.clear();
  aliveMemo.clear();
  recentGraveProbes.clear();
}

/**
 * Mark a community dissolved locally, for the client that just PUBLISHED the
 * tombstone, so its page flips read-only at once (CORD-02 §9).
 */
export async function markDissolvedLocally(
  queryClient: QueryClient,
  idHex: string,
  atMs: number,
): Promise<void> {
  await rememberDissolved(idHex, atMs);
  queryClient.setQueryData<number | null>(["concord", "dissolved", idHex], atMs);
}

/** What the dissolved probe needs of the Nostr client. */
interface ProbeNostr {
  relay(url: string): {
    query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrEvent[]>;
  };
}

/**
 * Pending dissolved-address probes per relay. Each community's address is a
 * distinct pubkey no batcher can merge, so a boot burst is collected into one
 * multi-filter REQ per relay (per-address `limit` isolation kept); results demux
 * by wrap author.
 */
const dissolvedProbes = new Map<string, Map<string, Array<ProbeWaiter>>>();
const dissolvedProbeTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Filters per probe REQ; relays cap a REQ's filters, and closing one past it fails them all. */
const DISSOLVED_PROBE_FILTERS = 16;

interface ProbeWaiter {
  resolve: (events: NostrEvent[]) => void;
  reject: (error: unknown) => void;
}

/**
 * The wraps at `pk`'s dissolved address on `url`. Rejects when the relay didn't
 * answer ("no answer" ≠ "no grave").
 */
function probeDissolved(nostr: ProbeNostr, url: string, pk: string): Promise<NostrEvent[]> {
  return new Promise((resolve, reject) => {
    let byPk = dissolvedProbes.get(url);
    if (!byPk) {
      byPk = new Map();
      dissolvedProbes.set(url, byPk);
    }
    const waiters = byPk.get(pk) ?? [];
    waiters.push({ resolve, reject });
    byPk.set(pk, waiters);
    if (!dissolvedProbeTimers.has(url)) {
      dissolvedProbeTimers.set(url, setTimeout(() => void flushDissolvedProbes(nostr, url), 50));
    }
  });
}

async function flushDissolvedProbes(nostr: ProbeNostr, url: string): Promise<void> {
  dissolvedProbeTimers.delete(url);
  const byPk = dissolvedProbes.get(url);
  dissolvedProbes.delete(url);
  if (!byPk) return;

  const pks = [...byPk.keys()];
  const chunks: string[][] = [];
  for (let i = 0; i < pks.length; i += DISSOLVED_PROBE_FILTERS) chunks.push(pks.slice(i, i + DISSOLVED_PROBE_FILTERS));
  await Promise.all(chunks.map(async (chunk) => {
    let events: NostrEvent[];
    try {
      events = await nostr.relay(url).query(
        chunk.map((pk) => ({ kinds: [KIND_WRAP], authors: [pk], limit: 10 })),
        { signal: AbortSignal.timeout(8000) },
      );
    } catch (error) {
      for (const pk of chunk) for (const { reject } of byPk.get(pk)!) reject(error);
      return;
    }
    for (const pk of chunk) {
      const mine = events.filter((event) => event.pubkey === pk);
      for (const { resolve } of byPk.get(pk)!) resolve(mine);
    }
  }));
}

/**
 * The tombstone ms for a community we have EVER seen dissolved. Local only; used
 * by the wire to drop dead subscriptions and by the send path to refuse writes.
 */
export async function dissolvedAt(idHex: string): Promise<number | undefined> {
  const memo = dissolvedMemo.get(idHex);
  if (memo !== undefined) return memo;
  // "Alive" is memoized too (~37 store round-trips per community switch on
  // Android otherwise); only the tombstone path writes, and it updates the memo.
  if (aliveMemo.has(idHex)) return undefined;
  const stored = await readFolded<number>(dissolvedKey(idHex));
  if (typeof stored === "number") {
    dissolvedMemo.set(idHex, stored);
    return stored;
  }
  aliveMemo.add(idHex);
  return undefined;
}

/**
 * The tombstone ms for a community known only by its public identity (id, owner,
 * relays — what an invite bundle gives a non-member): the dissolved address
 * derives from the id alone (CORD-02 §9); the owner's seal and `eid` binding
 * authenticate it. Used by Discover and the join chain; writes no plane tenant.
 *
 * Answers on the first valid grave, else within `budgetMs`. A late grave is
 * still remembered. A "not found" is reused for {@link GRAVE_PROBE_REUSE_MS},
 * only for the same owner + relay set and only if some relay answered.
 */
export async function probeCommunityDissolved(
  nostr: ProbeNostr,
  target: { communityId: string; owner: string; relays: string[] },
  opts?: { budgetMs?: number },
): Promise<number | undefined> {
  // Lowercased: the persisted marker is keyed by lowercase `idHex`.
  const communityId = target.communityId.toLowerCase();
  const owner = target.owner.toLowerCase();
  const known = await dissolvedAt(communityId);
  if (known !== undefined) return known;
  const probeKey = `${communityId}|${owner}|${[...new Set(target.relays)].sort().join(",")}`;
  const recent = recentGraveProbes.get(probeKey);
  if (recent && Date.now() - recent.at < GRAVE_PROBE_REUSE_MS) return recent.result;
  let id: Uint8Array;
  try {
    id = hex32(communityId);
  } catch {
    return undefined;
  }
  const entry = {
    at: Date.now(),
    result: raceForGrave(nostr, communityId, owner, id, target.relays, opts?.budgetMs ?? GRAVE_PROBE_BUDGET_MS).then(
      ({ at, answered }) => {
        // Kept past in-flight only as a verdict some relay gave.
        if (at === undefined && !answered && recentGraveProbes.get(probeKey) === entry) {
          recentGraveProbes.delete(probeKey);
        }
        return at;
      },
    ),
  };
  recentGraveProbes.set(probeKey, entry);
  return entry.result;
}

/** How long a public-identity probe may hold its caller before answering "not found". */
const GRAVE_PROBE_BUDGET_MS = 4000;
/** How long a "not found" probe answers for the same community again. */
const GRAVE_PROBE_REUSE_MS = 60_000;
/** In-flight or recent public-identity probes, per `communityId|owner|sorted relays`. */
const recentGraveProbes = new Map<string, { at: number; result: Promise<number | undefined> }>();

function raceForGrave(
  nostr: ProbeNostr,
  communityId: string,
  owner: string,
  id: Uint8Array,
  relays: string[],
  budgetMs: number,
): Promise<{ at: number | undefined; answered: boolean }> {
  const group = dissolvedGroupKey(id);
  return new Promise((resolve) => {
    let settled = false;
    let pending = relays.length;
    /** Whether any relay answered (EOSE) before the verdict was given. */
    let answered = false;
    const finish = (value: number | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ at: value, answered });
    };
    const timer = setTimeout(() => finish(undefined), budgetMs);
    if (pending === 0) finish(undefined);
    for (const url of relays) {
      void probeDissolved(nostr, url, group.pk)
        .then(
          (wraps) => {
            answered = true;
            return wraps;
          },
          () => [] as NostrEvent[],
        )
        .then(async (wraps) => {
          for (const wrap of wraps) {
            let opened: OpenedEvent;
            try {
              opened = openWrap(wrap, group);
            } catch {
              continue;
            }
            if (!isDissolvedOpened(opened, owner, id)) continue;
            // Remembered even past the budget: the grave is terminal.
            await rememberDissolved(communityId, opened.ms).catch(() => undefined);
            finish(opened.ms);
            return;
          }
        })
        .finally(() => {
          pending -= 1;
          if (pending === 0) finish(undefined);
        });
    }
  });
}

/**
 * The tombstone's own ms, or `null` while the community lives. STICKY: death is
 * one-way (CORD-02 §9), so once seen it's persisted and a failed round can
 * never resurrect it. A timestamp so callers can judge whether a past action
 * predates the grave. `active` gates the network poll.
 */
export function useDissolved(community: Community | undefined, active = true) {
  const { nostr } = useNostr();
  const idHex = community?.idHex ?? null;

  return useQuery<number | null>({
    queryKey: ["concord", "dissolved", idHex],
    enabled: Boolean(community) && active,
    staleTime: 30_000,
    // Synchronous for a known-dead community, so the composer never flashes live.
    initialData: idHex && dissolvedMemo.has(idHex) ? dissolvedMemo.get(idHex)! : undefined,
    // Rare and terminal: a slow, foreground-only poll suffices.
    refetchInterval: active ? 5 * 60_000 : false,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      // Known dead → done; never re-derived.
      const known = await dissolvedAt(community!.idHex);
      if (known !== undefined) return known;

      const group = dissolvedGroupKey(community!.id);
      // The grave is a control-kind rumor; `isDissolvedOpened` authenticates it by the
      // SEAL SIGNER being the owner.
      const cached = await queryDissolvedGraves(community!.idHex, community!.owner);
      const cachedGrave = cached.find((o) => isDissolvedOpened(o, community!.owner, community!.id));
      if (cachedGrave) {
        await rememberDissolved(community!.idHex, cachedGrave.ms);
        return cachedGrave.ms;
      }

      // Via the per-relay collector (see `probeDissolved`).
      const results = await Promise.all(
        community!.relays.map((url) =>
          probeDissolved(nostr, url, group.pk).catch(() => [] as NostrEvent[]),
        ),
      );
      const opened = openPlaneWraps(results.flat(), [group]);
      if (opened.length > 0) {
        writeOpened(community!.idHex, opened, "control", {
          refounded: community!.rootEpoch > 0n,
        });
      }
      const grave = opened.find((o) => isDissolvedOpened(o, community!.owner, community!.id));
      if (!grave) return null;
      await rememberDissolved(community!.idHex, grave.ms);
      return grave.ms;
    },
  });
}

/**
 * Sign (plaintext seal) + wrap + broadcast one edition to the community relays.
 * `opts.relays` overrides the fan-out — a relay-list edition must reach BOTH
 * old and new relays.
 */
/** Sentinel so the store-read try/catch can't swallow the gate's own refusal. */
class DissolvedError extends Error {}

export async function publishEdition(
  nostr: ReturnType<typeof useNostr>["nostr"],
  community: Community,
  signer: StreamSigner,
  rumor: NostrRumor,
  opts?: { relays?: string[] },
): Promise<void> {
  // A dissolved community honors no new authority action (CORD-02 §9); gated here,
  // once, for every edition kind. Local store only; fails OPEN on a store error
  // (matching Vector). Both the persisted marker (the dissolving owner's only
  // record) and the stored plane count.
  let plane: OpenedEvent[] = [];
  try {
    if ((await dissolvedAt(community.idHex)) !== undefined) throw new DissolvedError();
    plane = await queryPlane(community.idHex, "control");
    if (plane.some((o) => isDissolvedOpened(o, community.owner, community.id))) {
      throw new DissolvedError();
    }
  } catch (e) {
    if (e instanceof DissolvedError) throw new Error(t({ id: "useControlPlane.dissolved", defaultMessage: "This community has been dissolved; it accepts no changes." }));
  }
  // On the vsk-13 Roster every edition is marked (CORD-04 §1), decided from the stored
  // `@everyone` when no current fold is cached (Vector reads its persisted head).
  const priorFold = await readControlFold(community.idHex);
  const ranked = priorFold?.rankedRoster === true ||
    rosterActivated(openControlEditions(plane), community.id, community.owner, new Map());
  if (ranked) rumor = markEdition(rumor, editionBinding(community.id));
  // The WRITE key: on a split epoch it's the staff-held control_root (CORD-02 §2);
  // non-staff fail here with a readable error.
  const control = currentControlWriteGroup(community);
  const wrap = await withSignerDeadline(
    sealEdition(rumor, control, signer),
    t({ id: "useControlPlane.signerTimeout", defaultMessage: "Your signer didn't answer, so the change wasn't made. Check it and try again." }),
  );
  const urls = opts?.relays ?? community.relays;
  if (urls.length === 0) throw new Error(t({ id: "useControlPlane.noRelaysConfigured", defaultMessage: "No relay accepted the change: the community has no relays configured." }));
  // Each relay retried until it takes the edition (Vector `publish_durable`): a Grant on one
  // relay that a reader doesn't ask is a Grant nobody sees. Auth-gating relays refuse a
  // stream-authored wrap until the NIP-42 wave re-authenticates; the retries outlive it.
  await publishDurable(nostr, urls, wrap, undefined, `${community.idHex.slice(0, 8)} edition`).catch((e: unknown) => {
    const reason = e instanceof Error ? e.message : "";
    throw new Error(
      reason
        ? t({ id: "useControlPlane.noRelayAcceptedWithReasons", defaultMessage: "No relay accepted the change: {reasons}" }, { reasons: reason })
        : t({ id: "useControlPlane.noRelayAccepted", defaultMessage: "No relay accepted the change." }),
    );
  });
  // Write our own edition to the store now, so the publisher's fold sees it even
  // if no relay echoes it back (or the `since` cursor skips it). Awaited: the
  // caller refreshes its fold on return, and a read ahead of the commit misses it.
  try {
    await writeOpened(community.idHex, [openWrap(wrap, control)], "control", {
      refounded: community.rootEpoch > 0n,
    });
    // Seen, so the relay's echo of it is not processed and rung a second time.
    notePlaneWrapsSeen([wrap.id]);
    // A store-only re-read: a fold resting on its snapshot reads the plane again only on this ring.
    emitWireScopes([`c2ctl:${community.idHex}`]);
  } catch {
    // best-effort — the relay echo remains the fallback
  }
  // A change to who may read or post: whoever made it settles what it moved, now.
  const vsk = rumor.tags.find((t) => t[0] === "vsk")?.[1];
  if (vsk !== undefined && ["1", "3", "4", "13", "14", "16", "17"].includes(vsk)) requestDutyNow(community.idHex, priorFold);
}

/**
 * The authority citation for an action (CORD-04 §5): the Grant edition the actor
 * acts under, by coordinate + version + hash. Absent for the owner.
 */
export function citationFor(
  community: Community,
  folded: FoldedControl | undefined,
  actorHex: string,
): AuthorityCitation | undefined {
  if (!folded || actorHex === community.owner) return undefined;
  const eid = grantLocator(community.id, hex32(actorHex));
  const head = folded.heads.get(bytesToHex(eid));
  if (!head) return undefined;
  return { entityId: eid, version: head.version, editionHash: head.hash };
}

/** Invalidate every read that folds from the control plane. */
export function invalidateControl(queryClient: ReturnType<typeof useQueryClient>, idHex: string): void {
  queryClient.invalidateQueries({ queryKey: ["concord", "control", idHex] });
}
