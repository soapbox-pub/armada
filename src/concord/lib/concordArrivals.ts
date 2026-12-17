/**
 * Arrival times for Concord chat. A rumor is dated by its sender's clock, so a clock
 * minutes slow, or a wrap a relay delivers well after it was written (a resend on
 * reconnect, PoW), lands under the reader's read stamp and is never counted unread.
 * A message that arrived LIVE is therefore counted unread by when it arrived here,
 * where that is more than ARRIVAL_SKEW_SECS after its own date: the
 * NIP-17 `dm17at` rule (`dm17Store.ts`), on the chat plane. A fact about this device,
 * not the rumor, kept beside it: one KV key per rumor, written by every writer of
 * Concord chat (the wire, the service worker, the Android service, the iOS extension).
 */

import { getArmadaDB } from "@/lib/db/armadaDB";
import { clockNowMs } from "@/lib/relayClock";
import { ARRIVAL_SKEW_SECS } from "@/lib/nip17/dm17Store";
import { KIND_COMMENT, KIND_MESSAGE } from "@/concord/lib/kinds";

/** How long a fact is kept: past this its message is read or scrolled away. */
const ARRIVAL_RETENTION_SECS = 30 * 24 * 60 * 60;

/** KV prefix of the facts; `c2at:<self>:<rumorId>`. */
export const CONCORD_ARRIVAL_PREFIX = "c2at:";

/** One arrival fact. `sent` and `channel` let a reader use it without the rumor. */
export interface ConcordArrival {
  /** Unix seconds by this device's (corrected) clock. */
  at: number;
  /** The rumor's own `created_at`. */
  sent: number;
  /** Its channel, hex. */
  channel: string;
}

export const concordArrivalKey = (self: string, rumorId: string) => `${CONCORD_ARRIVAL_PREFIX}${self}:${rumorId}`;

/** Whether a chat rumor that arrived at `at` is counted by that time: messages and thread replies only. */
export function concordArrivalCounts(kind: number, createdAt: number, at: number): boolean {
  return (kind === KIND_MESSAGE || kind === KIND_COMMENT) && Math.abs(at - createdAt) > ARRIVAL_SKEW_SECS;
}

/**
 * The fact for a rumor arriving live at `at`, or undefined where none is. Never the
 * viewer's own: its gap to arrival is only how long the send took.
 */
export function concordArrivalFact(
  self: string,
  rumor: { author: string; kind: number; createdAt: number; channelIdHex: string },
  at: number,
): ConcordArrival | undefined {
  if (!self || rumor.author === self) return undefined;
  // Only a late arrival is ever read (`concordAt` takes the later of the two).
  if (at <= rumor.createdAt) return undefined;
  if (!concordArrivalCounts(rumor.kind, rumor.createdAt, at)) return undefined;
  return { at, sent: rumor.createdAt, channel: rumor.channelIdHex };
}

/** When a rumor counts as having come in: its arrival where one is recorded, else its own date. */
export function concordAt(rumor: { rumorId: string; createdAt: number }, arrivals: ReadonlyMap<string, ConcordArrival> | undefined): number {
  const at = arrivals?.get(rumor.rumorId)?.at;
  return at !== undefined && at > rumor.createdAt ? at : rumor.createdAt;
}

/**
 * Per account, every recorded arrival by rumor id: read from KV once, then kept
 * current by every write here. The map's identity never changes for an account, so a
 * reload merges into it and readers re-scan only the channels that gained facts.
 */
interface ArrivalMemo {
  map: Map<string, ConcordArrival>;
  loaded: boolean;
  loading?: Promise<Map<string, ConcordArrival>>;
}
const arrivals = new Map<string, ArrivalMemo>();
/** Bumped per channel when a fact for it is added; one entry per channel that ever had one. */
const channelRevs = new Map<string, number>();
const listeners = new Set<() => void>();
let revision = 0;

/** `notify: false` when the caller's own store write re-renders the readers anyway. */
function bump(channels: Iterable<string>, notify = true): void {
  let any = false;
  for (const channel of channels) {
    channelRevs.set(channel, (channelRevs.get(channel) ?? 0) + 1);
    any = true;
  }
  if (!any) return;
  revision++;
  if (notify) for (const l of listeners) l();
}

/** The revision of the recorded arrivals: bumps whenever any channel gains a fact. */
export function concordArrivalsRevision(): number {
  return revision;
}

/** The revision of one channel's facts: a scan of it is current while this holds. */
export function concordArrivalsChannelRev(channelIdHex: string): number {
  return channelRevs.get(channelIdHex) ?? 0;
}

export function subscribeConcordArrivals(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function load(self: string, memo: ArrivalMemo): Promise<Map<string, ConcordArrival>> {
  const prefix = `${CONCORD_ARRIVAL_PREFIX}${self}:`;
  const kv = getArmadaDB().kv;
  const loading = kv.list<ConcordArrival>({ prefix }).then((entries) => {
    const floor = Math.floor(clockNowMs() / 1000) - ARRIVAL_RETENTION_SECS;
    const changed = new Set<string>();
    for (const { key, value } of entries) {
      if (!value || typeof value.at !== "number" || typeof value.sent !== "number" || typeof value.channel !== "string") continue;
      // Long read or long gone: the fact can no longer move an unread badge.
      if (value.at < floor) {
        void kv.delete(key).catch(() => undefined);
        continue;
      }
      const id = key.slice(prefix.length);
      if (memo.map.get(id)?.at === value.at) continue;
      memo.map.set(id, value);
      changed.add(value.channel);
    }
    memo.loaded = true;
    bump(changed);
    return memo.map;
  });
  memo.loading = loading;
  // A failed read is retried by the next caller rather than remembered as empty.
  void loading.catch(() => undefined).finally(() => {
    if (memo.loading === loading) memo.loading = undefined;
  });
  return loading;
}

/** The arrivals recorded for `self`: one map per account, filled as it loads. */
export function readConcordArrivals(self: string): Promise<Map<string, ConcordArrival>> {
  let memo = arrivals.get(self);
  if (!memo) arrivals.set(self, (memo = { map: new Map(), loaded: false }));
  if (memo.loaded && !memo.loading) return Promise.resolve(memo.map);
  const map = memo.map;
  return (memo.loading ?? load(self, memo)).catch(() => map);
}

/**
 * Merge in what another writer recorded (the Android service while the WebView slept):
 * one KV list per loaded account, and only channels that gained a fact are bumped.
 */
export function refreshConcordArrivals(): void {
  for (const [self, memo] of arrivals) {
    const after = memo.loading?.catch(() => undefined) ?? Promise.resolve();
    void after.then(() => load(self, memo)).catch(() => undefined);
  }
}

/** Drop every account's memo: logout's purge (and tests). */
export function forgetConcordArrivals(): void {
  arrivals.clear();
  channelRevs.clear();
  revision++;
  for (const l of listeners) l();
}

/**
 * Record the arrivals of rumors received live at `at`, before they are stored. A caller
 * whose store write follows passes `notify: false`: the write's ring re-renders the
 * badge, which reads the channel's revision then, so a second render pass is avoided.
 */
export async function noteConcordArrivals(
  self: string,
  rumors: ReadonlyArray<{ rumorId: string; author: string; kind: number; createdAt: number; channelIdHex: string }>,
  at: number,
  { notify = true }: { notify?: boolean } = {},
): Promise<void> {
  const facts: Array<[string, ConcordArrival]> = [];
  for (const r of rumors) {
    const fact = concordArrivalFact(self, r, at);
    if (fact) facts.push([r.rumorId, fact]);
  }
  if (facts.length === 0) return;
  const known = await readConcordArrivals(self);
  const fresh = facts.filter(([id]) => !known.has(id));
  if (fresh.length === 0) return;
  for (const [id, fact] of fresh) known.set(id, fact);
  bump(fresh.map(([, fact]) => fact.channel), notify);
  const kv = getArmadaDB().kv;
  await Promise.all(fresh.map(([id, fact]) => kv.set(concordArrivalKey(self, id), fact).catch(() => undefined)));
}
