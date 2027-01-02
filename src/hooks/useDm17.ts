/**
 * NIP-17 direct messages — sync, thread, and conversation hooks (beside the legacy
 * kind-4 engine). Wire format: `src/lib/nip17/protocol.ts`; store: `dm17Store.ts`.
 * - INBOX SYNC: throttled `{kinds:[1059], "#p":[me]}` top-up, since-scoped per relay
 *   watermark; the 2-day NIP-59 backdate slack is paid on full scans only. Ciphertext
 *   is never persisted.
 * - THREAD: local-first store read; older history pages the global `#p` stream.
 * - SEND: rumor → seals → wraps to each peer's kind-10050 relays, and our own copy to ours.
 *   Optimistic: the rumor id is computable synchronously.
 */

import { askRelayPowFloor, relayMaxLimit, relayPowFloor } from "@/hooks/useRelayInfo";
import { useNostr } from "@nostrify/react";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDecryptConsent } from "@/hooks/useDecryptConsent";
import { useDmRelayList, usePeerInboxes } from "@/hooks/useDmRelayList";
import { confirmedWithoutInbox, type PeerInbox } from "@/lib/nip17/peerInbox";
import { useEventStore } from "@/hooks/useEventStore";
import { useMutedPubkeys } from "@/hooks/useMuteList";
import { customEmojiReactionTags } from "@/hooks/useReactions";
import { useResumeEpoch } from "@/hooks/useResumeEpoch";
import { effectiveDmRelays } from "@/contexts/AppContext";
import { BoundedMap } from "@/lib/boundedMap";
import { normalizeRelayUrl } from "@/lib/platform";
import { isRelayUnreachable } from "@/lib/relayHealth";
import { nativeDmCoverage } from "@/lib/nativeNotifications";
import { mayBulkDecrypt, signerNeedsApproval } from "@/lib/bulkDecryptGate";
import {
  clearStuckWrap,
  isStuckWrap,
  noteStuckWrap,
  signerMayAnswerLater,
  stuckWrapsFor,
  stuckWrapsSig,
  subscribeStuckWraps,
  waitsOnSigner,
} from "@/lib/nip17/stuckWraps";
import { isSignerDecline } from "@/lib/signerAnswers";
import { getDecryptConsent } from "@/lib/decryptConsent";
import { deliverDmCallRumors } from "@/lib/dmCall";
import { isDmSynced, markDmSynced } from "@/lib/dmSynced";
import { invalidateOnce } from "@/lib/invalidateOnce";
import { STORE_READ } from "@/lib/storeQuery";
import { logSync } from "@/lib/syncLog";
import { markOwnWebPushEvent } from "@/lib/webPushState";
import {
  buildDmEditRumors,
  buildDmRumor,
  DM_RUMOR_KINDS,
  dmChatTags,
  dmDeleteTags,
  dmReactionTags,
  dmPinTags,
  dmTimerTags,
  dmWebxdcTags,
  expirationOf,
  isExpired,
  KIND_DM_CHAT,
  KIND_DM_DELETE,
  KIND_DM_FILE,
  KIND_DM_PEER_SIGNAL,
  KIND_DM_PIN,
  KIND_DM_REACTION,
  KIND_DM_TIMER,
  KIND_DM_WEBXDC,
  KIND_DM_WRAP,
  MAX_WRAP_BACKDATE_SECS,
  openDmWrap,
  sealDmRumor,
  sortDmThread,
  wrapDmSeal,
  type Dm17Signer,
  type DmWebxdcMeta,
  type OpenedDm,
} from "@/lib/nip17/protocol";
import { dmConvKey, dmConvPeers } from "@/lib/nip17/conversation";
import type { NostrRumor } from "@/lib/nostrRumor";
import {
  DM17_SEEN_CAP,
  drainLiveDmWraps,
  hasBufferedLiveDmWraps,
  mergeFreshDm17,
  onFreshDm17,
  queryDm17Conversations,
  queryDm17Pins,
  queryDm17Rumor,
  queryDm17Thread,
  queryDm17Timer,
  readDm17Cursor,
  readDm17SeenWrapIds,
  rebufferLiveDmWraps,
  sweepExpiredDm17Rumors,
  updateDm17Cursor,
  writeDm17Rumors,
  takeLiveWrapArrival,
  withArrival,
  noteDm17SeenWrapIds,
  forgetDm17SeenWrapLogs,
  type Dm17ConversationRow,
  type Dm17Cursor,
} from "@/lib/nip17/dm17Store";
import {
  claimInboxRetry,
  deliverWrap,
  dropInboxMissRecipient,
  inboxMissesVersion,
  missedInboxes,
  noteInboxMiss,
  readInboxMiss,
  splitMisses,
  retryAfterAuth,
  retryForPow,
  subscribeInboxMisses,
  upfrontPow,
  type InboxMiss,
  type PowRetry,
  type PublishWrap,
  type RecipientMiss,
  type RefusedMiss,
  type WrapDelivery,
} from "@/lib/nip17/inboxDelivery";
import { powDifficulty } from "@/lib/pow";
import type { Dm17PinnedMessage } from "@/lib/nip17/dm17Store";
import { persistDm17ThreadSnapshot, prewarmDm17ThreadSnapshot } from "@/lib/nip17/threadSnapshot";
import {
  parseDmPeerSignal,
  peerSignalContent,
  type PeerSignalEvent,
} from "@/lib/webxdcRealtime";
import { invalidateSyncTopic, registerSyncTopic, syncHalted, want } from "@/sync/syncManager";
import { useWireScopes } from "@/wire/useWireScopes";
import { dmThreadScope, emitWireScopes } from "@/wire/bus";
import { dm17NotifyCandidates, feedNotifyCandidates, noteWrapsOpened } from "@/wire/notify";
import type { SendStatus } from "@/hooks/useSendStatusMap";
import { shareByRumorId } from "@/lib/shareRows";
import type { NostrEvent, NostrFilter, NostrSigner } from "@nostrify/nostrify";
import { t } from "@/i18n";
import { nowSecs } from "@/lib/relayClock";
import { isTextSpanTag } from "@/lib/textSpans/tags";
import { withClientTag } from "@/lib/clientTag";
import { publishAfterAuth } from "@/lib/relayAuthSettled";

const SYNC_MIN_INTERVAL_MS = 30_000;
const EMPTY_PINS: Dm17PinnedMessage[] = [];
/** Wraps are backdated ≤ 2 days; a FULL scan re-reads this far behind the cursor. */
const RESYNC_SLACK_SECS = MAX_WRAP_BACKDATE_SECS + 3600;
/**
 * Slack for routine polls between full scans. Live delivery is the wire's standing
 * sub; a backdated wrap missed while it was deaf is caught by the next full scan.
 */
const NARROW_RESYNC_SLACK_SECS = 10 * 60;
const FULL_SCAN_INTERVAL_MS = 15 * 60_000;
const lastFullScanAt = new Map<string, number>();
/** Minimum time away for a return to count as a resume (vs. an alt-tab). */
const RESUME_MIN_AWAY_MS = 30_000;
const FOREGROUND_SYNC_MIN_MS = 30_000;
const lastForegroundSyncAt = new Map<string, number>();
const INBOX_PAGE = 500;
/**
 * An inbox read gives up on a relay this long after it last sent anything while its
 * connection is down (`queryRelayStrict`), and as a whole after
 * {@link INBOX_SCAN_CAP_MS}. A fixed total failed every full read on a slow link (two
 * days of wraps is ~400 KB a relay, 20-30 s on LTE), so the watermark never moved and
 * each launch downloaded the same window again; and a page of 200+ may wait in its
 * connection's queue behind other bulk reads before it is sent (`reqScheduler.ts`).
 */
export const INBOX_IDLE_MS = 8_000;
/** The least a relay's first message is waited for, connected or not (a large `#p` scan is slow to start). */
const INBOX_FIRST_MS = 30_000;
export const INBOX_SCAN_CAP_MS = 180_000;
const DECRYPT_WAVE = 4;
const THREAD_WINDOW = 300;
const SWEEP_MIN_INTERVAL_MS = 60_000;

let lastSweepAt = 0;

/** Drop rumors whose NIP-40 deadline passed. Throttled; reads filter expired rumors anyway. */
function sweepExpiredSoon(self: string): void {
  const now = Date.now();
  if (now - lastSweepAt < SWEEP_MIN_INTERVAL_MS) return;
  lastSweepAt = now;
  void sweepExpiredDm17Rumors(self).catch(() => undefined);
}

export function useDm17Support(): boolean {
  const { user } = useCurrentUser();
  return !!user?.signer.nip44;
}

type NostrPool = ReturnType<typeof useNostr>["nostr"];

export interface SyncCtx {
  nostr: NostrPool;
  signer: NostrSigner;
  self: string;
  method: string | undefined;
  relays: string[];
}

interface SyncOpts {
  force?: boolean;
  interactive?: boolean;
  /** Rewind every relay through the full NIP-59 backdate window. */
  full?: boolean;
  /** Open every wrap read again, seen or waiting on the signer: a rescan asked for by hand. */
  reopen?: boolean;
  /** Called as each relay's page with something new in it has been stored (this pass only). */
  onPageStored?: () => void;
}

const lastSyncAt = new Map<string, number>();
const lastSyncDeclined = new Map<string, boolean>();

/**
 * The relays one inbox pass reads: those it began with, and any a caller joining it names
 * while it still starts reads. The published 10050 lands after the config's relays, and a
 * relay it adds is where senders deliver, so it must not wait for the pass to end.
 */
export class InboxPassRelays {
  /** Every relay a caller of this pass named: what its cursor update keeps. */
  readonly named: Set<string>;
  private start?: (relays: string[]) => void;
  private queued: string[] = [];
  private closed = false;

  constructor(relays: readonly string[]) {
    this.named = new Set(relays);
  }

  /** Reads those of `relays` not yet in the pass; false when one can't be, as it has stopped starting reads. */
  cover(relays: readonly string[]): boolean {
    const added = relays.filter((relay) => !this.named.has(relay));
    if (added.length === 0) return true;
    if (this.closed) return false;
    for (const relay of added) this.named.add(relay);
    if (this.start) this.start(added);
    else this.queued.push(...added);
    return true;
  }

  /** From now on `start` reads each relay added; returns those added before. */
  open(start: (relays: string[]) => void): string[] {
    this.start = start;
    const queued = this.queued;
    this.queued = [];
    return queued;
  }

  close(): void {
    this.closed = true;
    this.start = undefined;
  }
}

const inflightSync = new Map<string, { pass: Promise<boolean>; full: boolean; firstPage: Promise<void>; relays: InboxPassRelays }>();

/**
 * Settles once the running inbox pass has stored its first page with anything new in it, or
 * ended; at once with none running. What the DM list shows first, whichever caller started it.
 */
export function whenDm17InboxFirstPage(self: string | undefined): Promise<void> {
  return (self ? inflightSync.get(self)?.firstPage : undefined) ?? Promise.resolve();
}

const seenWrapIds = new Map<string, Set<string>>();
const seenWrapsLoaded = new Map<string, Promise<void>>();

/**
 * Drops per-account sync bookkeeping and Mini App peer signals held in memory; for
 * logout's purge, after which a stale seen-set would skip wraps whose rumors are gone.
 */
export function clearDm17SessionState(): void {
  lastFullScanAt.clear();
  lastForegroundSyncAt.clear();
  lastSyncAt.clear();
  lastSyncDeclined.clear();
  seenWrapIds.clear();
  seenWrapsLoaded.clear();
  forgetDm17SeenWrapLogs();
  walkedWrapIds.clear();
  heldHistoryPages.clear();
  for (const timer of historyPauses.values()) clearTimeout(timer);
  historyPauses.clear();
  historyCtxs.clear();
  dmPeerSignalStore.clear();
}

function seenSetFor(self: string): Set<string> {
  let set = seenWrapIds.get(self);
  if (!set) seenWrapIds.set(self, (set = new Set()));
  return set;
}

/**
 * Must complete before any `seenSetFor` filter, or a cold launch re-decrypts the whole
 * slack window.
 */
function loadSeenWraps(self: string): Promise<void> {
  let p = seenWrapsLoaded.get(self);
  if (!p) {
    p = readDm17SeenWrapIds(self)
      .then((ids) => {
        const seen = seenSetFor(self);
        for (const id of ids) seen.add(id);
      })
      .catch(() => undefined);
    seenWrapsLoaded.set(self, p);
  }
  return p;
}

/** Appends what this pass opened to the persisted log; the session set is trimmed in memory only. */
function persistSeenWraps(self: string, opened: readonly string[]): void {
  const seen = seenSetFor(self);
  if (seen.size > DM17_SEEN_CAP) {
    let drop = seen.size - (DM17_SEEN_CAP >> 1);
    for (const id of seen) {
      if (drop-- <= 0) break;
      seen.delete(id);
    }
  }
  if (opened.length > 0) noteDm17SeenWrapIds(self, opened);
}

// Mini App peer signals (Vector's DM realtime discovery): kind-30078 rumors inside gift
// wraps naming an iroh node address. Live data, never stored; a bare (unwrapped) 30078 is
// never admitted, since anyone could put a node into our dial set.

export function dmWebxdcPeerScope(conversation: string, topic: string): string {
  return `dm:webxdc-peer:${conversation}:${topic}`;
}

export const DM_WEBXDC_PEER_SCOPE = "dm:webxdc-peer";

const dmPeerSignalStore = new Map<string, PeerSignalEvent[]>();
const DM_PEER_SIGNAL_MAX = 100;
/** Conversation×topic keys kept; the least recently signalled is dropped past it. */
const DM_PEER_SIGNAL_KEYS_MAX = 256;

function peerSignalKey(conversation: string, topic: string): string {
  return `${conversation}\u0000${topic}`;
}

/**
 * Keyed by conversation as well as topic: a signal from one DM must not put its author
 * into a session opened from another.
 */
export function getDmPeerSignals(conversation: string, topic: string): PeerSignalEvent[] {
  return dmPeerSignalStore.get(peerSignalKey(conversation, topic)) ?? [];
}

/**
 * Converts Vector's DM spelling (operation in CONTENT, topic/address in tags) to the
 * canonical fold input shared with Concord.
 */
function dispatchDmPeerSignal(dm: OpenedDm): void {
  const signal = parseDmPeerSignal(dm.content, dm.tags);
  if (!signal) return;
  const conversation = dmConvKey(dm.peers);
  if (!conversation) return;

  const key = peerSignalKey(conversation, signal.topic);
  const existing = dmPeerSignalStore.get(key) ?? [];
  // Re-inserted so Map order is recency order for the key cap.
  dmPeerSignalStore.delete(key);
  existing.push({
    author: dm.author,
    content: peerSignalContent(signal.topic, signal.op === "ad" ? signal.addr : undefined),
    ms: dm.createdAt * 1000,
  });
  if (existing.length > DM_PEER_SIGNAL_MAX) {
    existing.splice(0, existing.length - DM_PEER_SIGNAL_MAX);
  }
  dmPeerSignalStore.set(key, existing);
  while (dmPeerSignalStore.size > DM_PEER_SIGNAL_KEYS_MAX) {
    dmPeerSignalStore.delete(dmPeerSignalStore.keys().next().value!);
  }

  emitWireScopes([dmWebxdcPeerScope(conversation, signal.topic), DM_WEBXDC_PEER_SCOPE]);
}

/**
 * Open wraps (consent-gated) and persist the DM rumors; false when the gate deferred.
 * Background (non-interactive) syncs defer rather than pop the consent prompt.
 */
async function openAndStore(
  ctx: SyncCtx,
  wraps: NostrEvent[],
  interactive: boolean,
  opts?: {
    /** False keeps wraps out of the seen memo and their plaintext out of the signer's decrypt cache. */
    remember?: boolean;
    /** Once aborted nothing is written, and the call reports false. */
    signal?: AbortSignal;
    /** Receives how many wraps opened, peer signals and foreign kinds included, and why the rest didn't. */
    stats?: { opened: number; rejected?: Map<string, number>; stuck?: Set<string> };
  },
): Promise<boolean> {
  const remember = opts?.remember ?? true;
  if (wraps.length === 0) return true;
  const needsApproval = signerNeedsApproval(ctx.method);
  if (!interactive && needsApproval && getDecryptConsent() !== "allowed") {
    lastSyncDeclined.set(ctx.self, true);
    return false;
  }
  const targets = wraps.map((w) => ({ counterparty: w.pubkey, ciphertext: w.content }));
  if (!(await mayBulkDecrypt(ctx.signer, "nip44", targets, needsApproval))) {
    lastSyncDeclined.set(ctx.self, true);
    return false;
  }
  lastSyncDeclined.set(ctx.self, false);

  const seen = seenSetFor(ctx.self);
  // Opened before: stored again (idempotent) but not notified again.
  const seenBefore = new Set(wraps.filter((w) => seen.has(w.id)).map((w) => w.id));
  const opened: OpenedDm[] = [];
  const peerSignals: OpenedDm[] = [];
  const openedWrapIds: string[] = [];
  const newlySeen: string[] = [];
  const tally = opts?.stats?.rejected;
  const openOpts = {
    ...(remember ? {} : { cache: false }),
    ...(tally ? { rejected: (why: string) => tally.set(why, (tally.get(why) ?? 0) + 1) } : {}),
  };
  const stuckIds = new Set<string>();

  // Bounded waves: each wrap costs two synchronous NIP-44 opens, so one big batch blocks
  // the main thread; setTimeout(0) between waves yields.
  for (let i = 0; i < wraps.length; i += DECRYPT_WAVE) {
    await Promise.all(
      wraps.slice(i, i + DECRYPT_WAVE).map(async (wrap) => {
        const arrivedAt = takeLiveWrapArrival(wrap.id);
        let signerAway = false;
        let declined = false;
        const unwrapped = await openDmWrap(wrap, ctx.signer as Dm17Signer, ctx.self, {
          ...openOpts,
          signerFailed: (error) => {
            signerAway = signerMayAnswerLater(ctx.method, error);
            declined = isSignerDecline(error);
          },
        });
        // Not seen: a signer that gave nothing back is asked again, not taken as an answer.
        if (signerAway) {
          stuckIds.add(wrap.id);
          if (!opts?.signal?.aborted && !syncHalted()) noteStuckWrap(ctx.self, wrap, declined);
          return;
        }
        if (isStuckWrap(ctx.self, wrap.id)) clearStuckWrap(ctx.self, wrap.id);
        if (remember && !seen.has(wrap.id)) {
          seen.add(wrap.id);
          newlySeen.push(wrap.id);
        }
        if (!unwrapped) return;
        const dm = withArrival(unwrapped, arrivedAt, ctx.self);
        openedWrapIds.push(wrap.id);
        if (opts?.stats) opts.stats.opened++;
        // Peer signals are live routing, not history: dispatched, not stored.
        if (dm.kind === KIND_DM_PEER_SIGNAL) {
          peerSignals.push(dm);
          return;
        }
        // Foreign rumor kinds (e.g. Concord invites, kind 3313) are handled by their own paths.
        if (DM_RUMOR_KINDS.includes(dm.kind)) opened.push(dm);
      }),
    );
    if (i + DECRYPT_WAVE < wraps.length) await new Promise((r) => setTimeout(r, 0));
    if (opts?.signal?.aborted) return false;
  }

  if (opts?.stats?.stuck) for (const id of stuckIds) opts.stats.stuck.add(id);
  // Logout's purge halts sync first: nothing decrypted may land after it.
  if (opts?.signal?.aborted || syncHalted()) return false;
  await writeDm17Rumors(ctx.self, opened);
  feedNotifyCandidates(dm17NotifyCandidates(
    seenBefore.size > 0 ? opened.filter((dm) => !seenBefore.has(dm.wrapId)) : opened,
    ctx.self,
  ));
  noteWrapsOpened(openedWrapIds);
  if (remember) persistSeenWraps(ctx.self, newlySeen);
  // Vector's call signals share the kind.
  deliverDmCallRumors(peerSignals);
  for (const signal of peerSignals) dispatchDmPeerSignal(signal);

  return true;
}

let liveDm17Pass: Promise<"consumed" | "empty" | "deferred"> | undefined;

/**
 * Decrypt wraps the wire already buffered from its live sub — no relay round trip.
 * "empty" (nothing buffered) is the only result that should trigger a forced fetch;
 * "deferred" re-buffers for a later retry. Concurrent callers coalesce because the drain
 * is destructive. Interactive surfaces only.
 */
export async function openLiveDm17Wraps(
  ctx: SyncCtx,
  opts?: { interactive?: boolean },
): Promise<"consumed" | "empty" | "deferred"> {
  const prior = liveDm17Pass;
  if (prior) {
    const result = await prior;
    // Drain again if wraps arrived meanwhile; never loop on "deferred" (would spin on consent).
    if (result === "deferred" || !hasBufferedLiveDmWraps()) return result;
    return openLiveDm17Wraps(ctx, opts);
  }
  const pass = runLiveDm17Pass(ctx, opts);
  liveDm17Pass = pass;
  try {
    return await pass;
  } finally {
    liveDm17Pass = undefined;
  }
}

async function runLiveDm17Pass(
  ctx: SyncCtx,
  opts?: { interactive?: boolean },
): Promise<"consumed" | "empty" | "deferred"> {
  if (!ctx.self || !ctx.signer.nip44) return "empty";
  const wraps = drainLiveDmWraps();
  if (wraps.length === 0) return "empty";
  await loadSeenWraps(ctx.self);
  const seen = seenSetFor(ctx.self);
  const fresh = wraps.filter((w) => !seen.has(w.id) && !waitsOnSigner(ctx.self, w.id));
  // Already decrypted elsewhere — handled, not "empty".
  if (fresh.length === 0) return "consumed";
  // On decline, re-buffer so the next interactive pass / poll retries.
  if (!(await openAndStore(ctx, fresh, opts?.interactive ?? false))) {
    rebufferLiveDmWraps(fresh);
    return "deferred";
  }
  // No cursor write: the live buffer carries no relay attribution.
  return "consumed";
}

const stuckRetries = new Map<string, Promise<number>>();

/**
 * Put the wraps the signer gave nothing back for to it again, now: a click, so it may
 * prompt. Resolves to how many are still stuck.
 */
export function retryStuckDm17Wraps(ctx: SyncCtx): Promise<number> {
  const running = stuckRetries.get(ctx.self);
  if (running) return running;
  const pass = (async () => {
    const wraps = stuckWrapsFor(ctx.self);
    if (wraps.length > 0 && ctx.signer.nip44) {
      logSync("dm", `retrying ${wraps.length} wrap(s) the signer didn't open`);
      await openAndStore(ctx, wraps, true);
    }
    return stuckWrapsFor(ctx.self).length;
  })().finally(() => stuckRetries.delete(ctx.self));
  stuckRetries.set(ctx.self, pass);
  return pass;
}

/**
 * Settings' "Rescan messages": one full, interactive pass over the backdate window that
 * opens every wrap again (opened ones come from the decrypt cache), then the stuck ones
 * outside it. Manual only; the automatic scans keep their gates.
 */
export async function rescanDm17Messages(ctx: SyncCtx): Promise<{ reached: boolean; stuck: number }> {
  logSync("dm", "rescan asked for by hand");
  const reached = await syncDm17Inbox(ctx, { force: true, full: true, interactive: true, reopen: true });
  const stuck = await retryStuckDm17Wraps(ctx);
  return { reached, stuck };
}

/** A manual DM rescan: undefined when there is nothing to scan (logged out, DMs off). */
export function useRescanDm17Messages(): (() => Promise<{ reached: boolean; stuck: number }>) | undefined {
  const ctx = useDm17SyncCtx();
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const rescan = useCallback(() => rescanDm17Messages(ctxRef.current!), []);
  return ctx && ctx.relays.length > 0 ? rescan : undefined;
}

/** How many DM wraps are waiting on the signer, and a retry that asks it again. */
export function useStuckDm17Wraps(): { count: number; retrying: boolean; retry: () => Promise<number> } {
  const ctx = useDm17SyncCtx();
  useSyncExternalStore(subscribeStuckWraps, stuckWrapsSig);
  const count = ctx ? stuckWrapsFor(ctx.self).length : 0;
  const [retrying, setRetrying] = useState(false);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const retry = useCallback(async () => {
    const current = ctxRef.current;
    if (!current) return 0;
    setRetrying(true);
    try {
      return await retryStuckDm17Wraps(current);
    } finally {
      setRetrying(false);
    }
  }, []);
  return { count, retrying, retry };
}

/** Top up the gift-wrap inbox. A consent decline leaves the cursor unadvanced. */
export async function syncDm17Inbox(ctx: SyncCtx, opts?: SyncOpts): Promise<boolean> {
  if (!ctx.self || !ctx.signer.nip44 || ctx.relays.length === 0) return false;
  // Without consent a background pass would download a full page per relay and then
  // decline at the decrypt gate; don't fetch at all.
  if (!opts?.interactive && signerNeedsApproval(ctx.method) && getDecryptConsent() !== "allowed") {
    lastSyncDeclined.set(ctx.self, true);
    return false;
  }
  // Concurrent callers coalesce onto ONE pass so a first sync never resolves against
  // a half-filled store.
  const inflight = inflightSync.get(ctx.self);
  if (inflight) {
    // A relay that joined the DM set since the pass began is read in it now.
    const covered = inflight.relays.cover(ctx.relays);
    const result = await inflight.pass;
    // A full recovery must not hide behind an in-flight narrow poll, nor a relay behind a
    // pass that had stopped taking them.
    if ((opts?.full && !inflight.full) || opts?.reopen || !covered) {
      // Await continuations may resume in either order; clear only the pass we awaited.
      if (inflightSync.get(ctx.self) === inflight) inflightSync.delete(ctx.self);
      return syncDm17Inbox(ctx, { ...opts, force: true });
    }
    return result;
  }
  const now = Date.now();
  const last = lastSyncAt.get(ctx.self) ?? 0;
  // Bypass the throttle for a deferred pass only once decrypting can succeed now.
  const retryDeclined =
    (lastSyncDeclined.get(ctx.self) ?? false) &&
    (opts?.interactive || getDecryptConsent() === "allowed" || !signerNeedsApproval(ctx.method));
  if (!opts?.force && !retryDeclined && now - last < SYNC_MIN_INTERVAL_MS) return false;
  lastSyncAt.set(ctx.self, now);

  let pageStored!: () => void;
  const firstPage = new Promise<void>((resolve) => (pageStored = resolve));
  const relays = new InboxPassRelays(ctx.relays);
  const pass = runInboxSync(ctx, {
    ...opts,
    onPageStored: () => {
      pageStored();
      opts?.onPageStored?.();
    },
  }, now, relays);
  void pass.finally(() => {
    relays.close();
    pageStored();
  }).catch(() => undefined);
  inflightSync.set(ctx.self, { pass, full: opts?.full ?? false, firstPage, relays });
  try {
    return await pass;
  } finally {
    if (inflightSync.get(ctx.self)?.pass === pass) inflightSync.delete(ctx.self);
  }
}

export interface Dm17RelayPage {
  url: string;
  events: NostrEvent[];
}

export interface Dm17RelayQueryResult {
  /** Relays that reached EOSE, including empty results. */
  pages: Dm17RelayPage[];
  /** Failed/timed-out relays. Their cursor must remain untouched. */
  failed: string[];
}

/**
 * Per-relay query results. Not `group(relays).query`: NPool aborts the fan-out 300ms
 * after the first EOSE, cutting off auth-gated relays mid NIP-42 handshake. `NRelay1.query`
 * retries after AUTH, bounded only by `signal`.
 */
export async function queryWrapsPerRelay(
  nostr: NostrPool,
  relays: string[],
  filter: NostrFilter | ((url: string) => NostrFilter),
  signal: AbortSignal,
  /** Give up on a relay after this long with nothing from it, rather than at `signal`'s fixed total. */
  idleMs?: number,
): Promise<Dm17RelayQueryResult> {
  const settled = await Promise.allSettled(
    relays.map(async (url): Promise<Dm17RelayPage> => ({
      url,
      events: await queryDmRelay(nostr, url, [typeof filter === "function" ? filter(url) : filter], signal, idleMs),
    })),
  );
  const pages: Dm17RelayPage[] = [];
  const failed: string[] = [];
  for (const [i, result] of settled.entries()) {
    if (result.status === "fulfilled") pages.push(result.value);
    else failed.push(relays[i]);
  }
  return { pages, failed };
}

function mergeRelayPages(pages: Dm17RelayPage[]): NostrEvent[] {
  const byId = new Map<string, NostrEvent>();
  for (const { events } of pages) {
    for (const event of events) byId.set(event.id, event);
  }
  return [...byId.values()];
}

/**
 * A page at least this long may have been cut short by the relay. Below
 * `INBOX_PAGE` because relays cap `limit` on their own (100 is common), and a
 * capped page reads like a short one.
 */
const CAPPED_PAGE_FLOOR = 100;
/** Pages a scan follows one relay's burst down before leaving it to the next scan. */
const FORWARD_MAX_PAGES = 10;

/**
 * One relay's answer: by idleness through `queryStrict` where the handle has it, else whole by
 * `signal`. `onEvent` hears each event as it arrives, where the handle can tell.
 */
export function queryDmRelay(
  nostr: Pick<NostrPool, "relay">,
  url: string,
  filters: NostrFilter[],
  signal: AbortSignal,
  idleMs?: number,
  onEvent?: (event: NostrEvent) => void,
): Promise<NostrEvent[]> {
  const handle = nostr.relay(url) as ReturnType<NostrPool["relay"]> & {
    queryStrict?: (
      filters: NostrFilter[],
      opts: { signal: AbortSignal; idleMs?: number; firstMs?: number; onEvent?: (event: NostrEvent) => void },
    ) => Promise<NostrEvent[]>;
  };
  return idleMs !== undefined && handle.queryStrict
    ? handle.queryStrict(filters, { signal, idleMs, firstMs: Math.max(idleMs, INBOX_FIRST_MS), ...(onEvent ? { onEvent } : {}) })
    : handle.query(filters, { signal });
}

/**
 * Page a since-bounded relay answer down to its `since` while pages keep coming
 * back full, so a burst wider than one page isn't skipped by the watermark.
 * `complete` is false if the floor wasn't reached. With `cap`, the relay's own stated
 * most-per-filter (NIP-11 `max_limit`), a page shorter than it and the limit is whole.
 */
export async function pageForwardRest(
  nostr: Pick<NostrPool, "relay">,
  relay: string,
  filter: NostrFilter,
  first: NostrEvent[],
  idleMs?: number,
  cap?: number,
): Promise<{ events: NostrEvent[]; complete: boolean }> {
  const events = [...first];
  let page = first;
  const mayBeCut = (p: NostrEvent[]) =>
    p.length >= CAPPED_PAGE_FLOOR && (cap === undefined || p.length >= Math.min(filter.limit ?? Infinity, cap));
  for (let n = 1; mayBeCut(page); n++) {
    if (n >= FORWARD_MAX_PAGES) return { events, complete: false };
    const until = Math.min(...page.map((event) => event.created_at)) - 1;
    if (filter.since !== undefined && until < filter.since) break;
    try {
      page = idleMs !== undefined
        ? await queryDmRelay(nostr, relay, [{ ...filter, until }], AbortSignal.timeout(INBOX_SCAN_CAP_MS), idleMs)
        : await nostr.relay(relay).query([{ ...filter, until }], { signal: AbortSignal.timeout(8000) });
    } catch {
      return { events, complete: false };
    }
    events.push(...page);
  }
  return { events, complete: true };
}

/**
 * Per-relay watermark: a scan completed at S proves later wraps have
 * `created_at ≥ S − MAX_WRAP_BACKDATE_SECS`, raised to the newest wrap returned.
 * Only kind 1059 may raise it — a non-backdated event would push it past in-flight
 * wraps and silently lose DMs.
 */
export function relayScanWatermarks(pages: Dm17RelayPage[], nowSecs: number): Record<string, number> {
  const floor = nowSecs - MAX_WRAP_BACKDATE_SECS;
  const out: Record<string, number> = {};
  for (const page of pages) {
    const backdated = page.events.filter((event) => event.kind === KIND_DM_WRAP);
    out[page.url] = Math.max(floor, ...backdated.map((event) => event.created_at));
  }
  return out;
}

/**
 * One relay's top-up filter. Gift wraps only: peer signals ride inside them, and a bare
 * kind-30078 would be unauthenticated and not backdated.
 */
export function dm17InboxFilter(
  self: string,
  cursor: Dm17Cursor | undefined,
  relay: string,
  full: boolean,
): NostrFilter {
  const newest = cursor?.relayNewest?.[relay];
  const filter: NostrFilter = { kinds: [KIND_DM_WRAP], "#p": [self], limit: INBOX_PAGE };
  if (newest !== undefined) {
    const slack = full ? RESYNC_SLACK_SECS : NARROW_RESYNC_SLACK_SECS;
    filter.since = Math.max(0, newest - slack);
  }
  return filter;
}

/** Whether the background service has received everything `relay` got since `since` (ms). */
export function serviceCovered(coverage: ReadonlyMap<string, number>, relay: string, since: number): boolean {
  const from = coverage.get(normalizeRelayUrl(relay) ?? relay);
  return from !== undefined && since > 0 && from <= since;
}

/** True only when the query completed and its wraps were consumed. */
async function runInboxSync(
  ctx: SyncCtx,
  opts: SyncOpts | undefined,
  now: number,
  relays: InboxPassRelays,
): Promise<boolean> {
  try {
    const [cursor, , covered] = await Promise.all([readDm17Cursor(ctx.self), loadSeenWraps(ctx.self), nativeDmCoverage()]);
    // Full-window cadence is PER RELAY, so a failed relay never inherits another's progress.
    const lastFullOf = (relay: string) =>
      Math.max(lastFullScanAt.get(`${ctx.self}\u0000${relay}`) ?? 0, cursor?.relayFullScanAt?.[relay] ?? 0);
    const fullRelays = new Set<string>();
    const filterFor = (relay: string) => dm17InboxFilter(ctx.self, cursor, relay, fullRelays.has(relay));
    const seen = seenSetFor(ctx.self);
    // Each relay's new wraps are opened and stored as that relay answers: a message shouldn't
    // wait on the slowest relay. Claimed here, so a wrap two relays hold opens once.
    const claimed = new Set<string>();
    const stores: Promise<boolean>[] = [];
    const storeNow = (events: NostrEvent[]) => {
      const mine = events.filter((w) =>
        !claimed.has(w.id) && (opts?.reopen || (!seen.has(w.id) && !waitsOnSigner(ctx.self, w.id))));
      for (const w of mine) claimed.add(w.id);
      if (mine.length === 0) return;
      const stored = openAndStore(ctx, mine, opts?.interactive ?? false);
      stores.push(stored);
      void stored.then((ok) => {
        if (ok) opts?.onPageStored?.();
      });
    };
    // A since-bounded page that came back full is the top of a burst, not all of it.
    const unfinished = new Set<string>();
    const result: Dm17RelayQueryResult = { pages: [], failed: [] };
    const scan: string[] = [];
    const reads: Promise<void>[] = [];
    const readRelay = async (url: string) => {
      // Asked alongside the page, which it decides the next ask for: whether a long page was cut.
      const maxLimit = filterFor(url).since !== undefined ? relayMaxLimit(url) : undefined;
      const first = await queryWrapsPerRelay(ctx.nostr, [url], filterFor, AbortSignal.timeout(INBOX_SCAN_CAP_MS), INBOX_IDLE_MS);
      const page = first.pages[0];
      if (!page) {
        result.failed.push(url);
        return;
      }
      const filter = filterFor(url);
      let events = page.events;
      if (filter.since !== undefined) {
        // Only a page long enough to have been cut waits for it: the relay may say it wasn't.
        const cap = page.events.length >= CAPPED_PAGE_FLOOR ? await maxLimit : undefined;
        const rest = await pageForwardRest(ctx.nostr, url, filter, page.events, INBOX_IDLE_MS, cap);
        if (!rest.complete) unfinished.add(url);
        events = rest.events;
      }
      result.pages.push({ url, events });
      storeNow(events);
    };
    const read = (urls: readonly string[]) => {
      for (const url of urls) {
        // Android: a relay the service has held live since our last full read of it
        // is not asked at all — everything published there since is already stored
        // (or in the drain).
        if (cursor?.relayNewest?.[url] !== undefined && serviceCovered(covered, url, lastFullOf(url))) continue;
        // A relay the service covers only since AFTER our last full read gets one
        // full read now to close that gap, and is skipped from then on.
        if (
          cursor?.relayNewest?.[url] === undefined || opts?.full || covered.has(normalizeRelayUrl(url) ?? url)
          || now - lastFullOf(url) >= FULL_SCAN_INTERVAL_MS
        ) fullRelays.add(url);
        scan.push(url);
        reads.push(readRelay(url));
      }
    };
    read(ctx.relays);
    const readLate = (urls: readonly string[]) => {
      logSync("dm", `inbox scan: reading ${urls.join(", ")} in the pass under way`);
      read(urls);
    };
    const queued = relays.open(readLate);
    if (queued.length > 0) readLate(queued);
    // Until every read has ended, including those of relays added meanwhile.
    for (let done = 0; done < reads.length;) {
      const upTo = reads.length;
      await Promise.all(reads.slice(done, upTo));
      done = upTo;
    }
    relays.close();
    if (scan.length === 0) return true;
    if (result.pages.length === 0) {
      logSync("dm", `inbox scan failed on all ${scan.length} relay(s)`);
      return false;
    }
    if (result.failed.length > 0) {
      logSync("dm", `inbox scan reached ${result.pages.length}/${scan.length} relay(s); ${result.failed.length} remain retryable (${result.failed.join(", ")})`);
    }

    const wraps = mergeRelayPages(result.pages);
    // Any relay's wraps deferred (no consent yet): retry the whole pass later.
    if (!(await Promise.all(stores)).every(Boolean)) return false;
    if (syncHalted()) return false;
    // Only successful, consumed pages advance their watermark; failed relays stay full-scan
    // candidates.
    const nowSecs = Math.floor(now / 1000);
    // Kept: every relay a caller of this pass named, not just the set it began with.
    const pruneRelaysTo = [...relays.named];
    // A relay whose burst wasn't read to its floor keeps its watermark, so the next scan retries it.
    const finished = result.pages.filter((page) => !unfinished.has(page.url));
    const relayNewest = relayScanWatermarks(finished, nowSecs);
    const relayFullScanAt: Record<string, number> = {};
    // A relay's first read is the newest page of its history, now opened: the history walk
    // starts below it rather than page through it again.
    const relayOldest: Record<string, number> = {};
    for (const page of finished) {
      if (fullRelays.has(page.url)) {
        lastFullScanAt.set(`${ctx.self}\u0000${page.url}`, now);
        relayFullScanAt[page.url] = now;
      }
      const pageWraps = page.events.filter((event) => event.kind === KIND_DM_WRAP);
      if (filterFor(page.url).since === undefined && pageWraps.length > 0) {
        relayOldest[page.url] = Math.min(...pageWraps.map((event) => event.created_at)) - 1;
      }
    }
    if (wraps.length > 0) {
      const newest = Math.max(...wraps.map((w) => w.created_at));
      const oldest = Math.min(...wraps.map((w) => w.created_at));
      await updateDm17Cursor(ctx.self, {
        newest,
        relayNewest,
        relayFullScanAt,
        relayOldest,
        // First full scan seeds the backfill floor; a short page means nothing deeper.
        ...(cursor ? {} : {
          oldest,
          exhausted: result.failed.length === 0 && result.pages.every((page) => page.events.length < INBOX_PAGE),
        }),
      }, { pruneRelaysTo });
    } else {
      await updateDm17Cursor(ctx.self, {
        relayNewest,
        relayFullScanAt,
        ...(cursor ? {} : {
          newest: nowSecs,
          oldest: nowSecs,
          exhausted: result.failed.length === 0,
        }),
      }, { pruneRelaysTo });
    }
    return true;
  } catch {
    // Best-effort; local-first reads already rendered.
    return false;
  }
}

/**
 * How long an older page waits on a relay that has sent nothing of it (from the ask, or
 * from its last event). A page of INBOX_PAGE may queue behind bulk reads, so not a fixed
 * total; and with another relay's page in, {@link OLDER_PAGE_GRACE_MS} instead: someone is
 * waiting on it, and a relay that answers late or never held it minutes.
 */
const OLDER_PAGE_QUIET_MS = 30_000;
const OLDER_PAGE_GRACE_MS = 8_000;

export interface OlderPageWait {
  quietMs: number;
  graceMs: number;
}

/**
 * Each relay's page by idleness, failing a relay that goes quiet (see OLDER_PAGE_QUIET_MS).
 * Its read is left on the wire rather than closed: the same page asked again takes it.
 */
async function queryOlderPage(
  nostr: Pick<NostrPool, "relay">,
  relays: string[],
  filter: NostrFilter,
  { quietMs, graceMs }: OlderPageWait,
): Promise<Dm17RelayQueryResult> {
  let answeredAt: number | undefined;
  const checks = new Set<() => void>();
  const settled = await Promise.allSettled(relays.map(async (url): Promise<Dm17RelayPage> => {
    const quiet = new AbortController();
    let heard = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const due = Math.min(
        heard + quietMs,
        answeredAt === undefined ? Infinity : Math.max(heard, answeredAt) + graceMs,
      );
      const wait = due - Date.now();
      if (wait <= 0) quiet.abort(new DOMException(`nothing from ${url}`, "TimeoutError"));
      else timer = setTimeout(check, wait);
    };
    checks.add(check);
    check();
    try {
      const events = await queryDmRelay(
        nostr,
        url,
        [filter],
        AbortSignal.any([quiet.signal, AbortSignal.timeout(INBOX_SCAN_CAP_MS)]),
        INBOX_IDLE_MS,
        () => {
          heard = Date.now();
        },
      );
      checks.delete(check);
      answeredAt ??= Date.now();
      for (const other of checks) other();
      return { url, events };
    } finally {
      clearTimeout(timer);
      checks.delete(check);
    }
  }));
  const pages: Dm17RelayPage[] = [];
  const failed: string[] = [];
  for (const [i, outcome] of settled.entries()) {
    if (outcome.status === "fulfilled") pages.push(outcome.value);
    else failed.push(relays[i]);
  }
  return { pages, failed };
}

/**
 * Page the global `#p` gift-wrap stream older than `until` (wrap authors are ephemeral,
 * so there's no per-peer filter). `exhausted` is inferred from a short page and may be a
 * relay capping `limit`, so callers must be able to un-latch it.
 */
export async function pageOlderDmWraps(
  ctx: SyncCtx,
  until: number,
  interactive: boolean,
  wait: OlderPageWait = { quietMs: OLDER_PAGE_QUIET_MS, graceMs: OLDER_PAGE_GRACE_MS },
): Promise<{ oldest?: number; exhausted: boolean; scanned: number }> {
  // A relay that won't connect would hold the page OLDER_PAGE_QUIET_MS: one in its cooldown
  // counts as failed instead, its range still retryable.
  const down = ctx.relays.filter((relay) => isRelayUnreachable(relay));
  const result = await queryOlderPage(
    ctx.nostr,
    ctx.relays.filter((relay) => !down.includes(relay)),
    { kinds: [KIND_DM_WRAP], "#p": [ctx.self], until, limit: INBOX_PAGE },
    wait,
  );
  result.failed.push(...down);
  // No successful relay: throw so callers keep `hasMore` open and retry the range.
  if (result.pages.length === 0) throw new Error("DM backfill failed on every relay");
  const wraps = mergeRelayPages(result.pages);
  // Every relay that answered is out: a dead or AUTH-walled one must not keep
  // the view paging forever (the latch resets per conversation).
  if (wraps.length === 0) {
    return { exhausted: true, scanned: 0 };
  }
  const oldest = Math.min(...wraps.map((w) => w.created_at)) - 1;
  await loadSeenWraps(ctx.self);
  const seen = seenSetFor(ctx.self);
  await openAndStore(
    ctx,
    wraps.filter((w) => !seen.has(w.id) && !waitsOnSigner(ctx.self, w.id)),
    interactive,
  );
  await updateDm17Cursor(ctx.self, { oldest });
  return {
    oldest,
    exhausted: result.failed.length === 0 && result.pages.every((page) => page.events.length < INBOX_PAGE),
    scanned: wraps.length,
  };
}

/** Pages one history round reads per relay; the topic re-queues itself until every relay is walked. */
const HISTORY_PAGES_PER_RELAY = 2;
/**
 * How long a round waits on one relay's page before going on without it. The page isn't
 * given up on: it stays on the wire, held, and the relay's next round takes its answer
 * rather than asking again. Waited out, a relay that answers minutes late or never held
 * the round, the other relays' walks and the background lane with it.
 */
const HISTORY_PAGE_WAIT_MS = 30_000;
/** Wraps the history walk opened, so another relay's copy isn't opened again. */
const walkedWrapIds = new Set<string>();
const WALKED_WRAP_CAP = 20_000;
/** A remote signer's page: each wrap is two decrypt requests to the bunker or extension. */
const REMOTE_HISTORY_PAGE = 50;
/** Pause between rounds for a signer {@link historyPausesFor} names, so the walk never monopolizes it. */
const REMOTE_HISTORY_PAUSE_MS = 30_000;

/**
 * Whether the walk pauses between rounds for this login's signer: one each decrypt reaches
 * over a relay (a bunker) or an app switch (a NIP-55 signer). An extension answers in the
 * browser, and the topic's minimum interval leaves it room between rounds.
 */
export function historyPausesFor(method: string | undefined): boolean {
  return signerNeedsApproval(method) && method !== "extension";
}
const historyPauses = new Map<string, ReturnType<typeof setTimeout>>();

interface HeldHistoryPage {
  /** What it asks for: a round asking anything else asks anew. */
  asks: string;
  read: Promise<NostrEvent[]>;
  settled: boolean;
  /** Its `limit`: the most wraps it can hold. */
  limit: number;
}

/**
 * Per account and relay, the page a round stopped waiting on (HISTORY_PAGE_WAIT_MS). One
 * dropped costs little: a round asking the same page while it's still out joins it
 * (`NostrBatcher`), and only one that landed meanwhile is asked again.
 */
const heldHistoryPages = new BoundedMap<string, HeldHistoryPage>({
  name: "dm17HeldHistoryPages",
  max: 32,
  // In wraps, ~1.5 KB each: a few pages of INBOX_PAGE.
  maxSize: 4 * INBOX_PAGE,
  sizeOf: (held) => held.limit,
  maxAgeMs: 10 * 60_000,
});

/**
 * One relay's history page: one held for it that has landed, else asked for and waited on
 * at most HISTORY_PAGE_WAIT_MS (or until `signal`), then held. `{ held }` while it is out:
 * the round goes on without it, and `held` settles when it lands.
 */
async function takeHistoryPage(
  ctx: SyncCtx,
  relay: string,
  filter: NostrFilter,
  signal: AbortSignal,
  waitMs: number,
): Promise<NostrEvent[] | { held: Promise<unknown> }> {
  const key = `${ctx.self}\u0000${relay}`;
  const asks = JSON.stringify(filter);
  let page = heldHistoryPages.get(key);
  if (page?.asks !== asks) page = undefined;
  if (page && !page.settled) return { held: page.read };
  heldHistoryPages.delete(key);
  if (!page) {
    // By idleness: a page of INBOX_PAGE may wait in its connection's queue behind bulk reads.
    // Not bound to the round's signal, so a page out when a round ends is still taken.
    const read = queryDmRelay(ctx.nostr, relay, [filter], AbortSignal.timeout(INBOX_SCAN_CAP_MS), INBOX_IDLE_MS);
    const held: HeldHistoryPage = { asks, read, settled: false, limit: filter.limit ?? INBOX_PAGE };
    const settle = () => {
      held.settled = true;
    };
    read.then(settle, settle);
    page = held;
  }
  const out = page;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const waited = new Promise<"wait">((resolve) => {
    if (signal.aborted) {
      resolve("wait");
      return;
    }
    timer = setTimeout(() => resolve("wait"), waitMs);
    onAbort = () => resolve("wait");
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const answer = await Promise.race([out.read, waited]);
    if (answer !== "wait") return answer;
    if (!out.settled) {
      heldHistoryPages.set(key, out);
      return { held: out.read };
    }
    return await out.read;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * How far a relay's walk got, for the trace: a UTC minute, or the seconds themselves past
 * what a Date holds, since a wrap is dated by whoever signed it.
 */
function traceUntil(until: number): string {
  if (until <= 0) return "done";
  const at = new Date(until * 1000);
  return Number.isNaN(at.getTime()) ? String(until) : at.toISOString().slice(0, 16).replace("T", " ");
}

export interface Dm17HistoryOutcome {
  /** Some relay still has history below its `relayOldest`. */
  more: boolean;
  /** The round read at least one page into the store. */
  progressed: boolean;
  /** A relay errored or the decrypt gate declined. */
  failed: boolean;
  /** More fetched wraps failed to open than opened: not worth an immediate requeue. */
  mostlyUnopened: boolean;
  /** The signer was asked to open something: a remote signer rests before the next round. */
  signerUsed: boolean;
  /** Settles when a page the round went on without lands: the next round takes it. */
  waiting?: Promise<void>;
}

/**
 * One round of the background history walk: each relay's `#p` stream is paged
 * down from its own `relayOldest` until a page comes back EMPTY. Not until a
 * short one: relays cap `limit` on their own, so a short page proves nothing.
 * Relays are read side by side, so a slow one holds back only itself; their pages
 * open one at a time, and a wrap two relays hold opens once.
 */
export async function walkDm17History(
  ctx: SyncCtx,
  signal: AbortSignal,
  pageWaitMs = HISTORY_PAGE_WAIT_MS,
): Promise<Dm17HistoryOutcome> {
  const idle: Dm17HistoryOutcome = { more: false, progressed: false, failed: false, mostlyUnopened: false, signerUsed: false };
  if (!ctx.signer.nip44 || ctx.relays.length === 0) return idle;
  // Background work never prompts.
  if (signerNeedsApproval(ctx.method) && getDecryptConsent() !== "allowed") return idle;
  await loadSeenWraps(ctx.self);
  const cursor = await readDm17Cursor(ctx.self);
  const pending = ctx.relays.filter((relay) => !cursor?.relayExhaustedAt?.[relay] && !isRelayUnreachable(relay));
  if (pending.length === 0) return idle;

  let progressed = false;
  let failed = false;
  let declined = false;
  let opened = 0;
  let unopened = 0;
  const waiting: Promise<unknown>[] = [];
  // For the sync trace: relays the round went on without, what was read, why counted wraps
  // didn't open, and how far each relay's walk got (0: to its end).
  const stalled: string[] = [];
  const rejected = new Map<string, number>();
  let pagesRead = 0;
  let wrapsRead = 0;
  let wrapsNew = 0;
  const reached: Record<string, number> = {};
  const fail = (relay: string, why: unknown) => {
    failed = true;
    stalled.push(`${relay} failed (${why instanceof Error ? why.message : String(why)})`);
  };
  // A remote signer answers each decrypt over a relay round trip: small pages.
  const limit = signerNeedsApproval(ctx.method) ? REMOTE_HISTORY_PAGE : INBOX_PAGE;
  // Wraps a page is opening now, so another relay's copy isn't opened beside it.
  const claimed = new Set<string>();
  // One page opens at a time: the signer, or the main thread, is shared by every relay's walk.
  let opening: Promise<unknown> = Promise.resolve();
  // Each page's progress is kept as it is stored, so a round a slow relay holds loses
  // nothing. The cursor only covers pages already stored, so an abort keeps it; a halted
  // scheduler means logout's purge has begun.
  const keep = async (patch: Partial<Dm17Cursor>) => {
    if (!syncHalted()) await updateDm17Cursor(ctx.self, patch);
  };
  const walkRelay = async (relay: string) => {
    let until = cursor?.relayOldest?.[relay];
    for (let n = 0; n < HISTORY_PAGES_PER_RELAY && !signal.aborted && !declined; n++) {
      const filter: NostrFilter = { kinds: [KIND_DM_WRAP], "#p": [ctx.self], limit };
      if (until !== undefined) filter.until = until;
      let page: NostrEvent[] | { held: Promise<unknown> };
      try {
        page = await takeHistoryPage(ctx, relay, filter, signal, pageWaitMs);
      } catch (error) {
        fail(relay, error);
        return;
      }
      if ("held" in page) {
        waiting.push(page.held);
        stalled.push(`${relay} still out`);
        return;
      }
      if (signal.aborted) return;
      if (page.length === 0) {
        pagesRead++;
        progressed = true;
        reached[relay] = 0;
        await keep({ relayExhaustedAt: { [relay]: Date.now() } });
        return;
      }
      // A relay that ignores `until` would hand the same page back every round.
      const asked = until;
      if (asked !== undefined && page.some((wrap) => wrap.created_at > asked)) {
        fail(relay, `answered past until ${asked}`);
        return;
      }
      const next = Math.min(...page.map((wrap) => wrap.created_at)) - 1;
      const seen = seenSetFor(ctx.self);
      const fresh = page.filter((wrap) =>
        !seen.has(wrap.id) && !walkedWrapIds.has(wrap.id) && !claimed.has(wrap.id) && !waitsOnSigner(ctx.self, wrap.id));
      for (const wrap of fresh) claimed.add(wrap.id);
      pagesRead++;
      wrapsRead += page.length;
      wrapsNew += fresh.length;
      // Kept out of the persisted memo, whose eviction would otherwise push out the
      // recent wraps the forward scans rely on it for.
      const stats = { opened: 0, rejected: new Map<string, number>(), stuck: new Set<string>() };
      const turn = opening.then(() =>
        declined || signal.aborted ? false : openAndStore(ctx, fresh, false, { remember: false, signal, stats }));
      opening = turn.catch(() => undefined);
      let stored = false;
      try {
        stored = await turn;
      } finally {
        if (stored) {
          if (walkedWrapIds.size + fresh.length > WALKED_WRAP_CAP) walkedWrapIds.clear();
          for (const wrap of fresh) if (!stats.stuck.has(wrap.id)) walkedWrapIds.add(wrap.id);
        }
        for (const wrap of fresh) claimed.delete(wrap.id);
      }
      if (signal.aborted) return;
      if (!stored) {
        declined = true;
        return;
      }
      progressed = true;
      // Wrap signatures are never checked, so a relay can mint pages of junk forever.
      unopened += fresh.length - stats.opened;
      opened += stats.opened;
      for (const [why, n] of stats.rejected) rejected.set(why, (rejected.get(why) ?? 0) + n);
      until = next;
      if (until <= 0) {
        reached[relay] = 0;
        await keep({ relayExhaustedAt: { [relay]: Date.now() } });
        return;
      }
      reached[relay] = until;
      await keep({ relayOldest: { [relay]: until } });
    }
  };
  await Promise.all(pending.map((relay) => walkRelay(relay).catch((error: unknown) => fail(relay, error))));
  if (progressed && !syncHalted()) await updateDm17Cursor(ctx.self, {}, { pruneRelaysTo: ctx.relays });
  if (stalled.length > 0) logSync("dm", `history walk went on without ${stalled.join("; ")}`);
  if (pagesRead > 0) {
    // New wraps of a page the round stopped opening (a decline, a teardown): read again later.
    const left = wrapsNew - opened - unopened;
    const why = [...rejected].sort((a, b) => b[1] - a[1]).map(([reason, n]) => `${n}× ${reason}`).join("; ");
    const at = Object.entries(reached)
      .map(([relay, until]) => `${relay.replace(/^wss:\/\//, "")} ${traceUntil(until)}`)
      .join(", ");
    logSync(
      "dm",
      `history round: ${wrapsRead} wraps in ${pagesRead} page(s), ${wrapsRead - wrapsNew} already seen; opened ${opened} of ${
        wrapsNew} new${why ? ` (not opened: ${why})` : ""}${left > 0 ? `, ${left} left for a later round` : ""}${
        at ? `; walk at ${at}` : ""}`,
    );
  }
  const after = await readDm17Cursor(ctx.self);
  return {
    more: ctx.relays.some((relay) => !after?.relayExhaustedAt?.[relay] && !isRelayUnreachable(relay)),
    progressed,
    failed: failed || declined,
    mostlyUnopened: unopened > opened,
    signerUsed: opened + unopened > 0,
    ...(waiting.length > 0 ? { waiting: Promise.race(waiting).then(() => undefined, () => undefined) } : {}),
  };
}

const historyCtxs = new Map<string, SyncCtx>();

registerSyncTopic("dm17hist:", {
  minIntervalMs: 5_000,
  staleAfterMs: 60 * 60_000,
  handler: async ({ topic, signal }) => {
    const ctx = historyCtxs.get(topic.slice("dm17hist:".length));
    if (!ctx) throw new Error(`no DM history context for ${topic}`);
    const outcome = await walkDm17History(ctx, signal);
    // A page the round went on without runs the walk again once it lands, unless a
    // remote signer's pause is about to.
    void outcome.waiting?.then(() => {
      if (!historyPauses.has(topic)) invalidateSyncTopic(topic);
    });
    if (signal.aborted) return;
    // A failure that got nowhere backs off through the scheduler rather than spinning.
    if (outcome.failed && !outcome.progressed && !outcome.waiting) throw new Error("DM history walk made no progress");
    // A round that mostly fetched what wouldn't open waits for the stale pass, unless a page
    // still out runs the walk again as it lands.
    if (!outcome.more || !outcome.progressed || outcome.mostlyUnopened) {
      if (outcome.mostlyUnopened && outcome.more && !outcome.waiting) {
        logSync("dm", "history walk: mostly unopened, so the next round waits for the hourly pass");
      }
      return;
    }
    // The pause spares a slow signer: a round of pages already open asked it nothing.
    if (!historyPausesFor(ctx.method) || !outcome.signerUsed) {
      invalidateSyncTopic(topic);
      return;
    }
    clearTimeout(historyPauses.get(topic));
    historyPauses.set(topic, setTimeout(() => {
      historyPauses.delete(topic);
      invalidateSyncTopic(topic);
    }, REMOTE_HISTORY_PAUSE_MS));
  },
});

/**
 * Walk the whole NIP-17 inbox in the background, so local search covers history
 * older than the forward scans ever reached. Only where decrypting is silent:
 * a local key, or bulk-decrypt consent already given. Mounted once by DmSyncLifecycle.
 */
export function useDm17HistoryWalk(): void {
  const ctx = useDm17SyncCtx();
  const { consent } = useDecryptConsent();
  useEffect(() => {
    if (!ctx || ctx.relays.length === 0) return;
    if (signerNeedsApproval(ctx.method) && consent !== "allowed") return;
    historyCtxs.set(ctx.self, ctx);
    const release = want(`dm17hist:${ctx.self}`, "prefetch");
    return () => {
      release();
      if (historyCtxs.get(ctx.self) === ctx) historyCtxs.delete(ctx.self);
    };
  }, [ctx, consent]);
}

/**
 * Whether the history walk still has relays to read, so search can say its
 * answer may be partial. False where the walk doesn't run (decrypting would prompt).
 */
export function useDm17HistoryIncomplete(enabled = true): boolean {
  const ctx = useDm17SyncCtx();
  const { consent } = useDecryptConsent();
  const walks = !!ctx && ctx.relays.length > 0 && (!signerNeedsApproval(ctx.method) || consent === "allowed");
  const query = useQuery<boolean>({
    queryKey: ["dm17", "history-incomplete", ctx?.self, ctx?.relays.join(",")],
    enabled: enabled && walks,
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      const cursor = await readDm17Cursor(ctx!.self);
      return ctx!.relays.some((relay) => !cursor?.relayExhaustedAt?.[relay] && !isRelayUnreachable(relay));
    },
  });
  return enabled && walks && (query.data ?? false);
}

/** The DM inbox relays (ours and our published 10050) with the signer that opens what they hold. */
export function useDm17SyncCtx(): SyncCtx | undefined {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  // Union effective DM relays with our published 10050 inbox: senders deliver to the
  // latter even when "use my own DM relays" is off.
  const { relays: publishedRelays } = useDmRelayList();
  // Normalized so one relay can't dial twice or fork its watermark. `dmsDisabled`
  // collapses this to empty (no DM sub, no wrap fetches).
  const relays = useMemo(
    () =>
      config.dmsDisabled
        ? []
        : [...new Set(
            [...effectiveDmRelays(config), ...publishedRelays]
              .map((url) => normalizeRelayUrl(url))
              .filter((url): url is string => url !== undefined),
          )],
    [config, publishedRelays],
  );
  const relayKey = relays.join(",");
  return useMemo(() => {
    if (!user?.pubkey || !user.signer.nip44) return undefined;
    return { nostr, signer: user.signer, self: user.pubkey, method: user.method, relays };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nostr, user, relayKey]);
}

/**
 * Recover the DM inbox (full backdate window) when a suspended client resumes or
 * reconnects; the standing socket may be dead. Mounted once by DmSyncLifecycle.
 * Uses useResumeEpoch/focusManager and onlineManager rather than separate listeners.
 */
export function useDm17ForegroundSync(): void {
  const ctx = useDm17SyncCtx();
  const epoch = useResumeEpoch(RESUME_MIN_AWAY_MS);

  // A relay that joins the DM set (the published 10050 lands after the config's relays,
  // and senders deliver there) is read now, in a pass already running if there is one,
  // not at the next poll.
  const relaysSeen = useRef<{ self: string; relays: Set<string> } | undefined>(undefined);
  useEffect(() => {
    if (!ctx) return;
    const before = relaysSeen.current;
    relaysSeen.current = { self: ctx.self, relays: new Set(ctx.relays) };
    if (before?.self !== ctx.self || ctx.relays.every((relay) => before.relays.has(relay))) return;
    void syncDm17Inbox(ctx, { force: true, interactive: false });
  }, [ctx]);

  useEffect(() => {
    if (!ctx) return;

    const recover = () => {
      const now = Date.now();
      if (now - (lastForegroundSyncAt.get(ctx.self) ?? 0) < FOREGROUND_SYNC_MIN_MS) return;
      lastForegroundSyncAt.set(ctx.self, now);
      void syncDm17Inbox(ctx, { force: true, full: true, interactive: false });
    };

    if (epoch > 0) recover();
    return onlineManager.subscribe((online) => {
      if (online) recover();
    });
  }, [ctx, epoch]);
}

interface PendingRumor {
  opened: OpenedDm;
  /** `undefined` = confirmed but not yet repainted from the store (see the prune effect). */
  status: SendStatus | undefined;
  /** Retried/discarded as one unit (an edit is replacement + kind-5 tombstone). */
  batch?: PendingPublish[];
}

interface PendingPublish {
  rumor: NostrRumor;
  opened: OpenedDm;
}

function rumorOf(opened: OpenedDm): NostrRumor {
  return {
    id: opened.rumorId,
    kind: opened.kind,
    content: opened.content,
    tags: opened.tags,
    created_at: opened.createdAt,
    pubkey: opened.author,
  };
}

/** Peers who sent a message after our first one in `messages` (ascending), so read ours. */
export function peersRepliedAfter(self: string, messages: readonly OpenedDm[]): ReadonlySet<string> {
  let ours = false;
  const replied = new Set<string>();
  for (const message of messages) {
    if (message.author === self) ours = true;
    else if (ours && hasRow(message.kind)) replied.add(message.author);
  }
  return replied;
}

/** Kinds shown as a message row, the only place an inbox miss is reported. */
function hasRow(kind: number): boolean {
  return kind === KIND_DM_CHAT || kind === KIND_DM_FILE;
}

/** The lookup confirmed they list no inbox: the composer notice says so, not each message. */
function knownWithoutInbox(found: ReadonlyMap<string, PeerInbox> | undefined, pubkey: string): boolean {
  return confirmedWithoutInbox(found?.get(pubkey));
}

/**
 * Where a message to someone with no inbox goes: the relays they say they read, and ours,
 * which theirs may come to be if they join. NIP-17 advises not sending at all; we
 * send, and the chat says it may not be seen (`withoutInbox`).
 */
function relaysWithoutInbox(inbox: PeerInbox | undefined, ours: readonly string[]): string[] {
  return inbox && inbox.relays.length > 0 ? [] : [...new Set([...(inbox?.fallback ?? []), ...ours])];
}

/** How long a relay has to answer a wrap. */
const WRAP_PUBLISH_MS = 8000;

/** How long a wrap's late OK is listened for: a socket opening on a phone's link can take most of it. */
const WRAP_LATE_OK_MS = 120_000;

/**
 * Clears a recipient from a noted miss once one of their inbox relays takes the wrap late.
 * Chained after the miss is noted, so an OK that already arrived still clears it.
 */
function clearLateArrivals(self: string, rumorId: string, missed: readonly RefusedMiss[], reached: ReadonlyMap<string, Promise<boolean>>): void {
  for (const { pubkey } of missed) {
    void reached.get(pubkey)?.then((yes) => {
      if (yes) dropInboxMissRecipient(self, rumorId, pubkey);
    });
  }
}

/** How long an inbox relay's NIP-42 handshake is waited for: a signer prompt the user answers. */
const AUTH_WAIT_MS = 60_000;

export interface Dm17Thread {
  /** Chat/file rumors, deletes applied, ascending. */
  messages: OpenedDm[];
  reactionsByTarget: Map<string, OpenedDm[]>;
  /** Timer changes inside the loaded window, ascending; one notice row per change. */
  timerChanges: OpenedDm[];
  /** Disappearing-messages timer in seconds; 0/undefined = off. Either side may set it. */
  timer: number | undefined;
  /** The timer for something sent now: waits for the stored one rather than taking undefined as off. */
  resolveTimer: () => Promise<number>;
  /** Both sides' messages then carry `sent_at + seconds` as their NIP-40 expiration. */
  setTimer: (seconds: number) => void;
  /** Pinned messages, newest pin first, wherever they sit in the history. */
  pins: Dm17PinnedMessage[];
  /** Pin or unpin a NIP-17 message for everyone in the conversation; either side may. */
  setPin: (targetId: string, pinned: boolean) => void;
  isLoading: boolean;
  /**
   * Whether NIP-17's first local paint has resolved: the snapshot's rows, or without one the
   * store read. The merged timeline holds its skeleton until then so the kind-4 half doesn't
   * paint ahead.
   */
  firstPaintReady: boolean;
  /**
   * Signer does NIP-44 and there's a publish target (peer's 10050, else our relays).
   * When false, callers use kind-4.
   */
  canSend: boolean;
  send: (content: string, extraTags?: string[][]) => Promise<void>;
  /**
   * Publish one Mini App state update (kind 3310) scoped to `uuid`. Metadata is passed as
   * fields so the tags are built correctly here.
   */
  sendWebxdc: (uuid: string, payload: string, meta?: DmWebxdcMeta) => Promise<void>;
  react: (targetId: string, targetKind: number, content: string, emojiUrl?: string) => void;
  removeReaction: (reactionRumorId: string) => void;
  deleteMessage: (targetId: string, targetKind: number) => void;
  /** Edit an own kind-14 using NIP-17's replacement + delete pair. */
  /** `spanTags`: the edited text's colour and time spans, replacing the original's. */
  editMessage: (targetId: string, content: string, spanTags?: string[][], attachmentTags?: string[][]) => Promise<void>;
  sendStatusFor: (id: string) => SendStatus | undefined;
  retry: (id: string) => void;
  discard: (id: string) => void;
  /** Who a message sent this session didn't reach the inbox of, and why; undefined when it reached all. */
  inboxMissFor: (id: string) => InboxMiss | undefined;
  /** Send it again to just those recipients' inboxes, after looking them up again. */
  retryInbox: (id: string) => void;
  /** Recipients confirmed to list no inbox who haven't answered us, so their app may not find these messages. */
  withoutInbox: string[];
  /**
   * Finish looking up the recipients' inboxes, as a send does, when the user starts writing:
   * a stranger's own relays aren't contacted before that. Once per conversation.
   */
  lookUpInboxes: () => void;
  loadOlder: () => Promise<number>;
  hasMore: boolean;
  isLoadingOlder: boolean;
}

/**
 * The decrypted NIP-17 thread for a conversation key (`dmConvKey`: one pubkey, or several
 * comma-joined for a group). `focusedRumorId` is admitted even beyond the window without
 * moving the history cursor.
 */
export function useDm17Thread(
  conversation: string | undefined,
  focusedRumorId?: string,
): Dm17Thread {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const ctx = useDm17SyncCtx();
  const { consent } = useDecryptConsent();
  const support = useDm17Support();
  const eventStore = useEventStore();

  const self = user?.pubkey;
  const peers = useMemo(
    () => (conversation ? dmConvPeers(conversation) : []),
    [conversation],
  );
  // Participants minus us; empty for Note to Self.
  const recipients = useMemo(
    () => peers.filter((peer) => peer !== self),
    [peers, self],
  );
  const inboxes = usePeerInboxes(recipients);
  const resolveInboxes = inboxes.resolve;
  const group = recipients.length > 1;
  // Same relay union the inbox sync uses.
  const myRelays = ctx?.relays ?? effectiveDmRelays(config);

  // Fall back to our own relays when no recipient has a 10050 inbox. A routing fact, not a
  // readiness signal: older clients never published 10050.
  const hasPeerInbox = recipients.some((peer) => (inboxes.byPeer.get(peer)?.relays.length ?? 0) > 0);
  const canSend = support && peers.length > 0 && (hasPeerInbox || myRelays.length > 0);

  const lookedUpFor = useRef<string | undefined>(undefined);
  const lookUpInboxes = useCallback(() => {
    if (!conversation || recipients.length === 0 || lookedUpFor.current === conversation) return;
    lookedUpFor.current = conversation;
    void resolveInboxes({ forSend: true }).catch(() => {
      lookedUpFor.current = undefined;
    });
  }, [conversation, recipients.length, resolveInboxes]);

  const [pending, setPending] = useState<Map<string, PendingRumor>>(new Map());
  useEffect(() => setPending(new Map()), [self, conversation]);

  const queryKey = useMemo(
    () => ["dm17", "thread", self, conversation, consent] as const,
    [self, conversation, consent],
  );

  // The store window only grows as backfill pages land, so refetches don't discard paged
  // history.
  const threadWindowRef = useRef<{
    self: string | undefined;
    conversation: string | undefined;
    limit: number;
  }>({ self, conversation, limit: THREAD_WINDOW });
  if (
    threadWindowRef.current.self !== self ||
    threadWindowRef.current.conversation !== conversation
  ) {
    threadWindowRef.current = { self, conversation, limit: THREAD_WINDOW };
  }

  // Single source for whether NIP-17 can contribute rows (skeleton gate + query).
  const queryEnabled = !!self && peers.length > 0 && support;
  // Which key's snapshot prewarm has settled. Derived at render time: a flag set from an
  // effect lags one render and lets the kind-4 half paint alone.
  const prewarmKey = useMemo(() => JSON.stringify(queryKey), [queryKey]);
  const [prewarmSettledKey, setPrewarmSettledKey] = useState<string | null>(null);

  // Paint the last window from a KV snapshot while the slower store read runs.
  useEffect(() => {
    if (!queryEnabled) return;
    let cancelled = false;
    void prewarmDm17ThreadSnapshot(queryClient, self!, conversation!, queryKey).finally(() => {
      if (!cancelled) setPrewarmSettledKey(prewarmKey);
    });
    return () => {
      cancelled = true;
    };
  }, [queryClient, self, conversation, queryEnabled, queryKey, prewarmKey]);

  const query = useQuery<OpenedDm[]>({
    queryKey,
    // Keyed: older pages shift every index (see shareRows).
    structuralSharing: shareByRumorId,
    // Store read: no retry ladder holding the skeleton over on-disk rumors. See storeQuery.
    ...STORE_READ,
    enabled: queryEnabled,
    queryFn: async ({ signal }) => {
      // LOCAL-FIRST: the inbox scan tops up in the background.
      const window = threadWindowRef.current;
      const before = queryClient.getQueryData<OpenedDm[]>(queryKey) ?? [];
      let rows = await queryDm17Thread(self!, peers, {
        limit: window.limit,
        signal,
      });
      // A full window would evict its oldest row per new live rumor; grow and re-read instead.
      if (before.length >= window.limit) {
        const beforeIds = new Set(before.map((row) => row.rumorId));
        const incoming = rows.reduce(
          (count, row) => count + (beforeIds.has(row.rumorId) ? 0 : 1),
          0,
        );
        if (incoming > 0) {
          window.limit += incoming;
          rows = await queryDm17Thread(self!, peers, { limit: window.limit, signal });
        }
      }
      if (ctx) void syncDm17Inbox(ctx, { interactive: true });
      sweepExpiredSoon(self!);
      return sortDmThread(rows);
    },
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  // A snapshot that found nothing settles with no rows, so the store read still has to land.
  const firstPaintReady = !queryEnabled || (prewarmSettledKey === prewarmKey && !query.isLoading);

  // Focused row is merged only into the render fold, so refetches can't drop it and it
  // can't drag the history cursor past the gap.
  const focusedQuery = useQuery<OpenedDm | undefined>({
    queryKey: ["dm17", "thread-focus", self, conversation, focusedRumorId ?? null],
    ...STORE_READ,
    enabled: !!self && peers.length > 0 && !!focusedRumorId && support,
    queryFn: ({ signal }) => queryDm17Rumor(self!, peers, focusedRumorId!, { signal }),
    staleTime: 10_000,
  });

  // Read separately so a timer set beyond the thread window still applies.
  const timerQueryKey = useMemo(
    () => ["dm17", "timer", self, conversation] as const,
    [self, conversation],
  );
  const timerQuery = useQuery<number>({
    queryKey: timerQueryKey,
    enabled: !!self && peers.length > 0 && support,
    queryFn: async ({ signal }) => (await queryDm17Timer(self!, peers, { signal })) ?? 0,
    staleTime: 10_000,
  });
  const timer = timerQuery.data;

  // Read separately for the same reason: a pin can name a message far out of the window.
  const pinsQueryKey = useMemo(
    () => ["dm17", "pins", self, conversation] as const,
    [self, conversation],
  );
  const pinsQuery = useQuery<Dm17PinnedMessage[]>({
    queryKey: pinsQueryKey,
    enabled: !!self && peers.length > 0 && support,
    queryFn: ({ signal }) => queryDm17Pins(self!, peers, { signal }),
    staleTime: 10_000,
  });
  const pins = pinsQuery.data ?? EMPTY_PINS;

  // `dm:wrap` — decrypt buffered live wraps directly (no refetch / NIP-42 re-auth); an
  // empty buffer falls back to a forced fetch.
  // `dm-thread:<peer>` — a durable write changed this conversation; re-read only (decrypting
  // would loop on the write's own ring).
  useWireScopes((scopes) => {
    if (!self || !conversation) return;
    if (ctx && scopes.has("dm:wrap")) {
      void openLiveDm17Wraps(ctx, { interactive: true }).then((result) => {
        if (result === "empty") void syncDm17Inbox(ctx, { force: true, interactive: true });
      });
    }
    // The durable write rings this scope; don't also re-read on `dm:wrap`.
    if (scopes.has(dmThreadScope(conversation))) {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: timerQueryKey });
      void queryClient.invalidateQueries({ queryKey: pinsQueryKey });
    }
  });

  // Re-fold exactly when a disappearing message's deadline passes.
  const [expiryTick, setExpiryTick] = useState(0);

  // Store + optimistic rows deduped by id, deletes applied, expired dropped.
  const { messages, reactionsByTarget, timerChanges, nextExpiry } = useMemo(() => {
    const now = nowSecs();
    const byId = new Map<string, OpenedDm>();
    for (const r of query.data ?? []) byId.set(r.rumorId, r);
    if (focusedQuery.data) byId.set(focusedQuery.data.rumorId, focusedQuery.data);
    for (const p of pending.values()) if (!byId.has(p.opened.rumorId)) byId.set(p.opened.rumorId, p.opened);

    const deleted = new Set<string>();
    for (const r of byId.values()) {
      if (r.kind !== KIND_DM_DELETE) continue;
      for (const [name, value] of r.tags) {
        if (name !== "e" || !value) continue;
        const target = byId.get(value);
        if (!target || target.author === r.author) deleted.add(value);
      }
    }

    const messages: OpenedDm[] = [];
    const reactionsByTarget = new Map<string, OpenedDm[]>();
    const timerChanges: OpenedDm[] = [];
    let nextExpiry: number | undefined;
    for (const r of byId.values()) {
      if (deleted.has(r.rumorId)) continue;
      // Client-side enforcement: an expired rumor is never rendered.
      if (isExpired(r.tags, now)) continue;
      const at = expirationOf(r.tags);
      if (at !== undefined && (nextExpiry === undefined || at < nextExpiry)) nextExpiry = at;
      if (r.kind === KIND_DM_CHAT || r.kind === KIND_DM_FILE) {
        messages.push(r);
      } else if (r.kind === KIND_DM_WEBXDC) {
        // Kind 3310 webxdc updates are read by useDmAppSync, not shown in chat.
      } else if (r.kind === KIND_DM_REACTION) {
        const target = r.tags.find(([n, v]) => n === "e" && v)?.[1];
        if (!target) continue;
        const list = reactionsByTarget.get(target) ?? [];
        list.push(r);
        reactionsByTarget.set(target, list);
      } else if (r.kind === KIND_DM_TIMER) {
        timerChanges.push(r);
      }
    }
    sortDmThread(messages);
    timerChanges.sort((a, b) => a.createdAt - b.createdAt || (a.rumorId < b.rumorId ? -1 : 1));
    return { messages, reactionsByTarget, timerChanges, nextExpiry };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, focusedQuery.data, pending, expiryTick]);

  // setTimeout clamps at ~24.8 days; longer deadlines re-arm on the next fold.
  useEffect(() => {
    if (nextExpiry === undefined) return;
    const delay = Math.min(nextExpiry * 1000 - Date.now(), 2 ** 31 - 1);
    const id = setTimeout(() => {
      if (self) sweepExpiredSoon(self);
      setExpiryTick((t) => t + 1);
    }, Math.max(0, delay));
    return () => clearTimeout(id);
  }, [nextExpiry, self]);

  const setStatus = useCallback((id: string, status: SendStatus | undefined) => {
    setPending((old) => {
      const entry = old.get(id);
      if (!entry) return old;
      const next = new Map(old);
      next.set(id, { ...entry, status });
      return next;
    });
  }, []);

  const dropPending = useCallback((id: string) => {
    setPending((old) => {
      const entry = old.get(id);
      if (!entry) return old;
      const next = new Map(old);
      for (const item of entry.batch ?? []) next.delete(item.rumor.id);
      next.delete(id);
      return next;
    });
  }, []);

  // Retire confirmed optimistic rows only once the store query contains them; dropping at
  // publish time blinks the row until the debounced repaint.
  useEffect(() => {
    const rows = query.data;
    if (!rows || rows.length === 0) return;
    setPending((old) => {
      if (old.size === 0) return old;
      const stored = new Set(rows.map((r) => r.rumorId));
      let next: Map<string, PendingRumor> | undefined;
      for (const [id, entry] of old) {
        // A failed row is not in the store; it stays until retried or discarded.
        if (entry.status !== undefined || !stored.has(id)) continue;
        next ??= new Map(old);
        next.delete(id);
      }
      return next ?? old;
    });
  }, [query.data]);

  const repliedAfterUs = useMemo(() => (self ? peersRepliedAfter(self, messages) : new Set<string>()), [self, messages]);
  // Only a confirmed absence: a lookup that got no answer says nothing, and someone who
  // answered a message of ours evidently reads where it went.
  const withoutInbox = useMemo(
    () => recipients.filter((peer) => knownWithoutInbox(inboxes.byPeer, peer) && !repliedAfterUs.has(peer)),
    [recipients, inboxes.byPeer, repliedAfterUs],
  );

  // Snapshot store rows only — a failed send must not come back looking confirmed.
  useEffect(() => {
    if (!self || !conversation) return;
    const rows = query.data;
    if (!rows || rows.length === 0) return;
    void persistDm17ThreadSnapshot(self, conversation, rows);
  }, [self, conversation, query.data]);

  const publishWrap = useCallback<PublishWrap>(
    (url, wrap, signal) => nostr.relay(url).event(wrap, { signal }),
    [nostr],
  );

  /**
   * {@link publishWrap} once the connection's NIP-42 handshake has settled; a relay never
   * challenged gets the ordinary send window.
   */
  const publishWrapAfterAuth = useCallback<PublishWrap>(
    (url, wrap, signal) => publishAfterAuth(nostr.relay(url), wrap, signal, WRAP_PUBLISH_MS),
    [nostr],
  );

  /**
   * One recipient's wrap of `seal`, to their inbox and `elsewhere`: mined up front only where
   * every inbox relay is known to ask for work, and once more after one refuses for it.
   */
  const deliverSeal = useCallback(
    async (
      seal: NostrEvent,
      recipient: string,
      inbox: readonly string[],
      elsewhere: readonly string[],
      wrapOpts: { expiresAt?: number },
    ): Promise<WrapDelivery> => {
      const pow = upfrontPow(await Promise.all(inbox.map(relayPowFloor)), powDifficulty());
      const wrap = await wrapDmSeal(seal, recipient, { ...wrapOpts, pow });
      const first = deliverWrap(
        publishWrap, wrap, recipient, inbox, elsewhere,
        AbortSignal.timeout(WRAP_PUBLISH_MS), AbortSignal.timeout(WRAP_LATE_OK_MS),
      );
      const retry: PowRetry = {
        floorOf: askRelayPowFloor,
        rewrap: (difficulty) => wrapDmSeal(seal, recipient, { ...wrapOpts, pow: difficulty }),
        minedTo: Math.max(powDifficulty(), pow),
      };
      return {
        stored: first.stored,
        reached: first.reached,
        inbox: first.inbox.then(async (miss) => {
          if (!miss) return undefined;
          try {
            const afterAuth = await retryAfterAuth(miss, wrap, publishWrapAfterAuth, AUTH_WAIT_MS);
            if (!afterAuth) return undefined;
            return await retryForPow(afterAuth, publishWrap, retry, WRAP_PUBLISH_MS);
          } catch {
            return miss;
          }
        }),
      };
    },
    [publishWrap, publishWrapAfterAuth],
  );

  /**
   * Seal + wrap + publish: one copy per recipient to their 10050 relays, and ours to our own.
   * Seals are SEQUENTIAL (NIP-07 rejects concurrent signEvent). Resolves once any copy is
   * stored, ours included, and fails only when none is; re-delivery dedupes on rumor id.
   * `inbox` settles after, with the recipients whose inbox has no copy or who have none.
   */
  const publishRumor = useCallback(
    async (rumor: NostrRumor): Promise<{ inbox: Promise<RecipientMiss[]>; reached: ReadonlyMap<string, Promise<boolean>> }> => {
      if (!user?.signer.nip44 || !self || peers.length === 0) {
        throw new Error("NIP-17 not available");
      }
      const signer = user.signer as unknown as Dm17Signer;

      // The NIP-40 deadline is copied onto the seal and repeated on the wrap for relays.
      const expiresAt = expirationOf(rumor.tags);
      // Waits out a lookup still running: read mid-lookup, the wraps reached only our relays.
      const inboxesFound = recipients.length > 0 ? await resolveInboxes({ forSend: true }) : undefined;

      const sealed: Array<{ recipient: string; seal: NostrEvent }> = [];
      for (const recipient of recipients) {
        sealed.push({ recipient, seal: await sealDmRumor(rumor, recipient, signer) });
      }
      const sealSelf = await sealDmRumor(rumor, self, signer);
      const wrapSelf = await wrapDmSeal(sealSelf, self, { expiresAt });

      // Persist our self-wrap BEFORE publishing: on Android the notification service dedupes
      // against this store, and the service worker suppresses this id for web push.
      await markOwnWebPushEvent(wrapSelf.id);
      await eventStore.then((s) => s.event(wrapSelf)).catch(() => undefined);

      const selfPublish =
        myRelays.length > 0
          ? nostr.group(myRelays).event(wrapSelf, { signal: AbortSignal.timeout(WRAP_PUBLISH_MS) })
          : Promise.reject(new Error("No relay to keep our copy on"));
      selfPublish.catch(() => undefined);
      if (recipients.length === 0) {
        await selfPublish;
        return { inbox: Promise.resolve([]), reached: new Map() };
      }

      const deliveries = await Promise.all(
        sealed.map(({ recipient, seal }) => {
          const inbox = inboxesFound?.get(recipient);
          return deliverSeal(seal, recipient, inbox?.relays ?? [], relaysWithoutInbox(inbox, myRelays), { expiresAt });
        }),
      );
      // Not each recipient's: an inbox that wants AUTH can take longer than a send waits, and
      // one that never takes it is reported as a miss.
      await Promise.any([selfPublish, ...deliveries.map((delivery) => delivery.stored)]);
      return {
        inbox: missedInboxes(deliveries),
        reached: new Map(sealed.map(({ recipient }, index) => [recipient, deliveries[index].reached])),
      };
    },
    [nostr, user, self, peers, recipients, resolveInboxes, deliverSeal, myRelays, eventStore],
  );

  /**
   * Optimistically render and publish one logical operation (an edit is replacement +
   * tombstone) as a single retry unit.
   */
  const dispatchBatch = useCallback(
    (items: PendingPublish[], visibleId: string, supersededId?: string) => {
      setPending((old) => {
        const next = new Map(old);
        if (supersededId) next.delete(supersededId);
        for (const item of items) {
          next.set(item.rumor.id, {
            opened: item.opened,
            status: item.rumor.id === visibleId ? "pending" : undefined,
            batch: item.rumor.id === visibleId && items.length > 1 ? items : undefined,
          });
        }
        return next;
      });
      void (async () => {
        try {
          let inbox: Promise<RecipientMiss[]> | undefined;
          let reached: ReadonlyMap<string, Promise<boolean>> = new Map();
          // Sequential: an edit must not race its own tombstone.
          for (const item of items) {
            const sent = await publishRumor(item.rumor);
            if (item.rumor.id === visibleId) ({ inbox, reached } = sent);
          }
          // Keep the optimistic row until the query reads it back (see the prune effect).
          if (self) await writeDm17Rumors(self, items.map((item) => item.opened));
          for (const item of items) setStatus(item.rumor.id, undefined);
          // Reported after the row reads as sent: a silent inbox relay takes the whole timeout.
          const visible = items.find((item) => item.rumor.id === visibleId);
          if (self && inbox && visible && hasRow(visible.rumor.kind)) {
            const rumorIds = items.map((item) => item.rumor.id);
            void inbox.then((missed) => {
              const { refused } = splitMisses(missed);
              noteInboxMiss(
                self,
                visibleId,
                refused.length > 0 ? { rumorIds, recipients: refused, group, retrying: false } : undefined,
              );
              clearLateArrivals(self, visibleId, refused, reached);
            });
          }
        } catch {
          setStatus(visibleId, "failed");
        }
      })();
    },
    [publishRumor, setStatus, self, group],
  );

  const dispatchRumor = useCallback(
    (rumor: NostrRumor, opened: OpenedDm) => {
      dispatchBatch([{ rumor, opened }], rumor.id);
    },
    [dispatchBatch],
  );

  const openedOf = useCallback(
    (rumor: NostrRumor): OpenedDm => ({
      rumorId: rumor.id,
      author: rumor.pubkey,
      kind: rumor.kind,
      content: rumor.content,
      tags: rumor.tags,
      createdAt: rumor.created_at,
      peers,
      wrapId: "",
    }),
    [peers],
  );

  // Ref so a send reads the current value, not a stale render's.
  const timerRef = useRef<number | undefined>(undefined);
  timerRef.current = timer;

  /**
   * Never assume "off" before the query lands: a cold IndexedDB read can take seconds, and a
   * fast typist would send a permanent message into a disappearing conversation.
   */
  const resolveTimer = useCallback(async (): Promise<number> => {
    const known = timerRef.current;
    if (known !== undefined) return known;
    if (peers.length === 0 || !self) return 0;
    return (await queryDm17Timer(self, peers).catch(() => undefined)) ?? 0;
  }, [peers, self]);

  /** The NIP-40 deadline for something sent now, or undefined when off. */
  const resolveExpiry = useCallback(async (): Promise<number | undefined> => {
    const seconds = await resolveTimer();
    return seconds > 0 ? nowSecs() + seconds : undefined;
  }, [resolveTimer]);

  const send = useCallback(
    async (content: string, extraTags?: string[][]) => {
      if (!canSend || !self || peers.length === 0) {
        throw new Error(t({ id: "useDm17.unreachable", defaultMessage: "This conversation isn't reachable over private DMs yet." }));
      }
      const trimmed = content.trim();
      if (!trimmed) return;
      const expiresAt = await resolveExpiry();
      const rumor = buildDmRumor({
        kind: KIND_DM_CHAT,
        content: trimmed,
        tags: withClientTag(dmChatTags(peers, { extraTags, expiresAt })),
        pubkey: self,
      });
      dispatchRumor(rumor, openedOf(rumor));
    },
    [canSend, self, peers, dispatchRumor, openedOf, resolveExpiry],
  );

  /**
   * NIP-17 edit: replace the kind-14 at its original timestamp, then tombstone the old id,
   * as one retry unit.
   */
  const editMessage = useCallback(
    async (targetId: string, content: string, spanTags: string[][] = [], attachmentTags: string[][] = []) => {
      if (!canSend || !self || peers.length === 0) {
        throw new Error(t({ id: "useDm17.unreachable", defaultMessage: "This conversation isn't reachable over private DMs yet." }));
      }
      const original = messages.find((message) => message.rumorId === targetId);
      if (!original || original.author !== self || original.kind !== KIND_DM_CHAT) {
        throw new Error(t({ id: "useDm17.onlyOwnEditable", defaultMessage: "Only your own NIP-17 chat messages can be edited" }));
      }
      const trimmed = content.trim();
      const spansBefore = original.tags.filter(isTextSpanTag);
      if (!trimmed || (trimmed === original.content.trim() && JSON.stringify(spanTags) === JSON.stringify(spansBefore) && attachmentTags.length === 0)) return;

      const source: NostrRumor = {
        id: original.rumorId,
        kind: original.kind,
        content: original.content,
        // The edit is this client's, not the original's.
        tags: withClientTag(original.tags),
        created_at: original.createdAt,
        pubkey: original.author,
      };
      const { replacement, deletion } = buildDmEditRumors(source, peers, trimmed, undefined, spanTags, attachmentTags);
      const items: PendingPublish[] = [replacement, deletion].map((rumor) => ({
        rumor,
        opened: openedOf(rumor),
      }));
      // Replacement first: if signing fails, the peer retains the original.
      dispatchBatch(items, replacement.id, original.rumorId);
    },
    [canSend, self, peers, messages, openedOf, dispatchBatch],
  );

  const react = useCallback(
    (targetId: string, targetKind: number, content: string, emojiUrl?: string) => {
      if (!canSend || !self || peers.length === 0) return;
      // Deferred so the reaction gets the same deadline a message sent now would.
      void (async () => {
        const expiresAt = await resolveExpiry();
        const rumor = buildDmRumor({
          kind: KIND_DM_REACTION,
          content,
          tags: withClientTag(dmReactionTags(
            peers,
            targetId,
            targetKind,
            customEmojiReactionTags(content, emojiUrl),
            expiresAt,
          )),
          pubkey: self,
        });
        dispatchRumor(rumor, openedOf(rumor));
      })();
    },
    [canSend, self, peers, dispatchRumor, openedOf, resolveExpiry],
  );

  /**
   * Written locally first, then published wrapped to the peer. Timer rumors carry no
   * expiration of their own — see KIND_DM_TIMER.
   */
  const setTimer = useCallback(
    (seconds: number) => {
      if (!canSend || !self || peers.length === 0) return;
      const next = Math.max(0, Math.floor(seconds));
      void (async () => {
        // Compare against the RESOLVED timer, or "Off" on a cold thread would silently no-op.
        if ((await resolveTimer()) === next) return;
        const rumor = buildDmRumor({
          kind: KIND_DM_TIMER,
          content: "",
          tags: dmTimerTags(peers, next),
          pubkey: self,
        });
        await writeDm17Rumors(self, [openedOf(rumor)]);
        await queryClient.invalidateQueries({ queryKey: timerQueryKey });
        await publishRumor(rumor).catch(() => {});
      })();
    },
    [canSend, self, peers, resolveTimer, openedOf, publishRumor, queryClient, timerQueryKey],
  );

  // A ref: the target is looked up at call time, so the setter keeps its identity.
  const pinTargetsRef = useRef({ messages, pins });
  pinTargetsRef.current = { messages, pins };
  // This session's own toggles by target rumor id (unique, so never reset).
  const lastPinAtRef = useRef(new Map<string, number>());

  /** Written locally first, then published wrapped to every participant, like a timer change. */
  const setPin = useCallback(
    (targetId: string, pinned: boolean) => {
      if (!canSend || !self || peers.length === 0) return;
      const { messages: loaded, pins: current } = pinTargetsRef.current;
      const target = loaded.find((m) => m.rumorId === targetId)
        ?? current.find((p) => p.rumorId === targetId);
      if (!target) return;
      // Newest wins per target, so a toggle must postdate the state it replaces, even within a second.
      const prior = Math.max(
        lastPinAtRef.current.get(targetId) ?? 0,
        current.find((p) => p.rumorId === targetId)?.pinnedAt ?? 0,
      );
      const createdAt = Math.max(nowSecs(), prior + 1);
      lastPinAtRef.current.set(targetId, createdAt);
      const rumor = buildDmRumor({
        kind: KIND_DM_PIN,
        content: pinned ? "pin" : "unpin",
        tags: dmPinTags(peers, targetId, expirationOf(target.tags)),
        pubkey: self,
        createdAt,
      });
      void (async () => {
        await writeDm17Rumors(self, [openedOf(rumor)]);
        await queryClient.invalidateQueries({ queryKey: pinsQueryKey });
        await publishRumor(rumor).catch(() => {});
      })();
    },
    [canSend, self, peers, openedOf, publishRumor, queryClient, pinsQueryKey],
  );

  /**
   * Write the kind-5 locally at once (the store's NIP-09 pass removes the target), publish
   * in the background.
   */
  const sendDelete = useCallback(
    (targetId: string, targetKind: number) => {
      if (!canSend || !self || peers.length === 0) return;
      const rumor = buildDmRumor({
        kind: KIND_DM_DELETE,
        content: "",
        tags: withClientTag(dmDeleteTags(peers, targetId, targetKind)),
        pubkey: self,
      });
      // Drop an optimistic target immediately (it may not be in the store yet).
      setPending((old) => {
        if (!old.has(targetId)) return old;
        const next = new Map(old);
        next.delete(targetId);
        return next;
      });
      void writeDm17Rumors(self, [openedOf(rumor)]);
      void publishRumor(rumor).catch(() => {});
    },
    [canSend, self, peers, openedOf, publishRumor],
  );

  const removeReaction = useCallback(
    (reactionRumorId: string) => sendDelete(reactionRumorId, KIND_DM_REACTION),
    [sendDelete],
  );

  const sendStatusFor = useCallback((id: string) => pending.get(id)?.status, [pending]);

  const retry = useCallback(
    (id: string) => {
      const entry = pending.get(id);
      if (!entry || entry.status !== "failed") return;
      if (entry.batch) {
        dispatchBatch(entry.batch, id);
        return;
      }
      dispatchRumor(rumorOf(entry.opened), entry.opened);
    },
    [pending, dispatchBatch, dispatchRumor],
  );

  const discard = dropPending;

  const missesVersion = useSyncExternalStore(subscribeInboxMisses, inboxMissesVersion);
  // Re-made whenever a miss changes, so rows read theirs again; a row with none stays undefined.
  const inboxMissFor = useCallback(
    (id: string) => (self ? readInboxMiss(self, id) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [self, missesVersion],
  );

  // A retry finds its rumors among what is loaded when it is asked for.
  const loadedRef = useRef({ rows: query.data, pending });
  loadedRef.current = { rows: query.data, pending };

  /**
   * Sends a message again to the recipients whose inbox missed it, after looking their
   * inboxes up again.
   */
  const retryInbox = useCallback(
    (id: string) => {
      if (!self || !user?.signer.nip44) return;
      const miss = claimInboxRetry(self, id);
      if (!miss) return;
      const signer = user.signer as unknown as Dm17Signer;
      const loaded = new Map<string, OpenedDm>();
      for (const row of loadedRef.current.rows ?? []) loaded.set(row.rumorId, row);
      for (const entry of loadedRef.current.pending.values()) loaded.set(entry.opened.rumorId, entry.opened);
      void (async () => {
        let recipients = miss.recipients;
        const reached = new Map<string, Promise<boolean>>();
        try {
          const found = await resolveInboxes({ fresh: true, forSend: true });
          const resend = miss.recipients.filter(({ pubkey }) => !knownWithoutInbox(found, pubkey));
          for (const rumorId of miss.rumorIds) {
            const opened = loaded.get(rumorId);
            if (!opened) throw new Error("Message is no longer loaded");
            const rumor = rumorOf(opened);
            const deliveries: WrapDelivery[] = [];
            for (const { pubkey } of resend) {
              const seal = await sealDmRumor(rumor, pubkey, signer);
              const wrapOpts = { expiresAt: expirationOf(rumor.tags) };
              const inbox = found.get(pubkey);
              deliveries.push(await deliverSeal(seal, pubkey, inbox?.relays ?? [], relaysWithoutInbox(inbox, []), wrapOpts));
            }
            const { refused } = splitMisses(await missedInboxes(deliveries));
            if (rumorId === id) {
              recipients = refused;
              resend.forEach(({ pubkey }, index) => reached.set(pubkey, deliveries[index].reached));
            }
          }
        } catch {
          // The misses stand as they were.
        }
        noteInboxMiss(self, id, recipients.length > 0 ? { ...miss, recipients, retrying: false } : undefined);
        clearLateArrivals(self, id, recipients, reached);
      })();
    },
    [self, user, resolveInboxes, deliverSeal],
  );

  /**
   * Publish one Mini App state update (kind 3310). Tags are built here so
   * `info`/`document`/`summary` aren't lost.
   */
  const sendWebxdc = useCallback(
    async (uuid: string, payload: string, meta?: DmWebxdcMeta) => {
      if (!canSend || !self || peers.length === 0) {
        throw new Error(t({ id: "useDm17.unreachable", defaultMessage: "This conversation isn't reachable over private DMs yet." }));
      }
      const expiresAt = await resolveExpiry();
      const rumor = buildDmRumor({
        kind: KIND_DM_WEBXDC,
        content: payload,
        tags: withClientTag(dmWebxdcTags(peers, uuid, { ...meta, expiresAt })),
        pubkey: self,
      });
      dispatchRumor(rumor, openedOf(rumor));
    },
    [canSend, self, peers, resolveExpiry, dispatchRumor, openedOf],
  );

  const [hasMore, setHasMore] = useState(true);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const oldestRef = useRef<number | undefined>(undefined);
  const loadingRef = useRef(false);
  useEffect(() => {
    oldestRef.current = undefined;
    setHasMore(true);
  }, [self, conversation]);

  const loadOlder = useCallback(async (): Promise<number> => {
    if (!ctx || !self || peers.length === 0 || loadingRef.current || !hasMore) return 0;
    loadingRef.current = true;
    setIsLoadingOlder(true);
    try {
      const window = threadWindowRef.current;
      const before = queryClient.getQueryData<OpenedDm[]>(queryKey) ?? [];
      // Wraps are backdated ≤ T, so `until` at the oldest WINDOW rumor reaches everything older.
      // A focus hit must not move this cursor.
      const until =
        oldestRef.current ??
        (before.length > 0 ? Math.min(...before.map((row) => row.createdAt)) : nowSecs());
      // A relay the history walk read to an empty page is already wholly in the
      // store, so a thread page there can only re-read it.
      const cursor = await readDm17Cursor(self);
      const unwalked = ctx.relays.filter((relay) => !cursor?.relayExhaustedAt?.[relay]);
      const { oldest, exhausted, scanned } = unwalked.length > 0
        ? await pageOlderDmWraps({ ...ctx, relays: unwalked }, until, true)
        : { oldest: undefined, exhausted: true, scanned: 0 };
      if (oldest !== undefined) oldestRef.current = oldest;

      // Probe deep enough for this conversation's rows beside existing ones, but clamp the new
      // floor to what this conversation returned (the stream is global). Always reach one more
      // THREAD_WINDOW into the store: decrypted history outlives relay-expired wraps.
      const probe = Math.max(window.limit, before.length) + Math.max(scanned, THREAD_WINDOW);
      const after = await queryDm17Thread(self, peers, { limit: probe });
      window.limit = Math.max(window.limit, after.length);
      const beforeIds = new Set(before.map((row) => row.rumorId));
      const added = after.reduce((count, row) => count + (beforeIds.has(row.rumorId) ? 0 : 1), 0);
      // Out of history only when relays are exhausted AND the store had nothing older.
      if (exhausted && added === 0) setHasMore(false);
      queryClient.setQueryData<OpenedDm[]>(queryKey, sortDmThread(after));
      return added;
    } catch {
      return 0;
    } finally {
      loadingRef.current = false;
      setIsLoadingOlder(false);
    }
  }, [ctx, self, peers, hasMore, queryClient, queryKey]);

  return {
    messages,
    reactionsByTarget,
    timerChanges,
    timer,
    resolveTimer,
    setTimer,
    pins,
    setPin,
    // Wait for a focused row's local lookup so the permalink hunter doesn't backfill first.
    isLoading: query.isLoading || (Boolean(focusedRumorId) && focusedQuery.isLoading),
    firstPaintReady,
    canSend,
    send,
    sendWebxdc,
    react,
    removeReaction,
    deleteMessage: sendDelete,
    editMessage,
    sendStatusFor,
    retry,
    discard,
    inboxMissFor,
    retryInbox,
    withoutInbox,
    lookUpInboxes,
    loadOlder,
    hasMore,
    isLoadingOlder,
  };
}

export interface Dm17Backfill {
  /**
   * Resolves the conversation keys NOT listed before the page; callers narrow it to what
   * they show.
   */
  loadOlder: () => Promise<string[]>;
  /** False once a page comes back empty or short THIS session. */
  hasMore: boolean;
  isLoading: boolean;
}

/**
 * Explicit older-history backfill from the conversation list; automatic sync only moves
 * forward, so older-only correspondents are otherwise invisible. Not scroll-driven (two NIP-44
 * opens per wrap). Ignores the persisted `exhausted` flag, which a capped relay can fake.
 */
export function useDm17Backfill(): Dm17Backfill {
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const ctx = useDm17SyncCtx();
  const self = user?.pubkey;
  const [hasMore, setHasMore] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const oldestRef = useRef<number | undefined>(undefined);
  const loadingRef = useRef(false);

  useEffect(() => {
    oldestRef.current = undefined;
    setHasMore(true);
  }, [self]);

  const loadOlder = useCallback(async (): Promise<string[]> => {
    if (!ctx || !self || loadingRef.current) return [];
    loadingRef.current = true;
    setIsLoading(true);
    try {
      // Resume from the persisted floor on the first press of the session.
      const cursor = oldestRef.current === undefined ? await readDm17Cursor(self) : undefined;
      const until =
        oldestRef.current ??
        (cursor?.oldest ? cursor.oldest - 1 : nowSecs());
      const before = await queryDm17Conversations(self);
      const known = new Set(before.map((c) => c.key));
      const { oldest, exhausted } = await pageOlderDmWraps(ctx, until, true);
      if (oldest !== undefined) oldestRef.current = oldest;
      if (exhausted) setHasMore(false);
      const after = await queryDm17Conversations(self);
      // Unconditional: a page can add messages without changing the conversation count.
      void queryClient.invalidateQueries({ queryKey: ["dm17", "conversations"] });
      return after.map((c) => c.key).filter((key) => !known.has(key));
    } catch {
      return [];
    } finally {
      loadingRef.current = false;
      setIsLoading(false);
    }
  }, [ctx, self, queryClient]);

  return { loadOlder, hasMore, isLoading };
}

export type Dm17Conversation = Dm17ConversationRow;

/**
 * NIP-17 conversations with their newest message, muted peers excluded. Local-first; pass
 * `interactive` from user-facing surfaces so the consent prompt may open. Merged with kind-4
 * at the consumer.
 */
export function useDm17Conversations(opts?: { interactive?: boolean }): {
  conversations: Dm17Conversation[];
  isLoading: boolean;
} {
  const interactive = opts?.interactive ?? false;
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const ctx = useDm17SyncCtx();
  const support = useDm17Support();
  const { consent } = useDecryptConsent();
  const { mutedPubkeys, ready: muteReady } = useMutedPubkeys();
  const self = user?.pubkey;

  const queryKey = useMemo(
    () => ["dm17", "conversations", self, consent, interactive] as const,
    [self, consent, interactive],
  );

  const query = useQuery<Dm17Conversation[]>({
    queryKey,
    enabled: !!self && support,
    queryFn: async ({ signal }) => {
      const rows = await queryDm17Conversations(self!, { signal });
      if (!ctx) return rows;

      // First sync: an empty store means "not synced yet", so wait for the pass and re-read.
      if (isDmSynced("nip17", self)) {
        void syncDm17Inbox(ctx, { interactive });
        return rows;
      }
      // Only as far as the first relay with something new, in this pass or one it joined:
      // the rest arrive through `onFreshDm17`, and a slow relay shouldn't hold the whole list.
      const pass = syncDm17Inbox(ctx, { interactive });
      void pass.then((ok) => {
        if (ok) markDmSynced("nip17", self);
      });
      await Promise.race([pass, whenDm17InboxFirstPage(self)]);
      return await queryDm17Conversations(self!, { signal });
    },
    staleTime: 15_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  useWireScopes((scopes) => {
    if (!self) return;
    if (ctx && scopes.has("dm:wrap")) {
      // Interactive surfaces always drain; the non-interactive dot drains only when decryption
      // is silent (never prompts from the rail).
      const silent = !signerNeedsApproval(ctx.method) || getDecryptConsent() === "allowed";
      if (interactive || silent) void openLiveDm17Wraps(ctx, { interactive });
    }
    // Every mounted copy hears the same ring: one refetch, not one per copy.
    if (scopes.has("dm") || scopes.has("dm:wrap")) invalidateOnce(queryClient, queryKey);
  });

  // What a write is about to store shows now; the read its commit rings for follows.
  useEffect(() => {
    if (!self) return;
    return onFreshDm17(self, (fresh) => {
      queryClient.setQueryData<Dm17Conversation[]>(queryKey, (old) => (old ? mergeFreshDm17(old, fresh, self) : old));
    });
  }, [self, queryClient, queryKey]);

  // Hide a conversation if ANY participant is muted — a group has no per-sender filter.
  const conversations = useMemo(() => {
    if (!muteReady) return [];
    return (query.data ?? []).filter((c) => !c.peers.some((peer) => mutedPubkeys.has(peer)));
  }, [query.data, mutedPubkeys, muteReady]);

  return { conversations, isLoading: query.isLoading || !muteReady };
}
