/**
 * Whether a NIP-17 wrap reached its recipient's inbox: the kind-10050 relays their app
 * reads DMs from. A wrap goes to that inbox alone (NIP-17), or to other relays only when no
 * inbox was found, so a send some relay stored can still have missed where they look.
 *
 * Misses are remembered for the session, for the row's warning: relay URLs, their refusals
 * and who was missed, never plaintext. Cleared on logout with the other bounded maps.
 */

import { BoundedMap } from "@/lib/boundedMap";
import { isDuplicateRefusal } from "@/lib/relayRefusal";

import type { NostrEvent } from "@nostrify/nostrify";

/** An inbox relay that didn't take a wrap: its OK message, or none when it didn't answer in time. */
export interface InboxRefusal {
  url: string;
  reason?: string;
}

/**
 * A recipient whose inbox has no copy: no kind-10050 list was found for them (`no-inbox`), or
 * every relay on it refused the wrap or stayed silent (`refused`).
 */
export type RecipientMiss =
  | { pubkey: string; cause: "no-inbox" }
  | { pubkey: string; cause: "refused"; refusals: InboxRefusal[] };

/** A sent message that some recipient's inbox has no copy of. */
export interface InboxMiss {
  /** What a retry sends again, in order: an edit's replacement travels with its tombstone. */
  rumorIds: string[];
  recipients: RecipientMiss[];
  /** Sent in a group, where "their inbox" names nobody. */
  group: boolean;
  /** A retry is out. */
  retrying: boolean;
}

export interface WrapDelivery {
  /** Settles once any relay took the wrap; rejects when every one refused or stayed silent. */
  stored: Promise<void>;
  /** The miss once the inbox relays have answered, or undefined when one of them took it. */
  inbox: Promise<RecipientMiss | undefined>;
}

export type PublishWrap = (url: string, wrap: NostrEvent, signal: AbortSignal) => Promise<void>;

interface Attempt {
  url: string;
  accepted: boolean;
  reason?: string;
}

/** Longest relay message kept: it is shown, and the relay chooses its length. */
const MAX_REASON_CHARS = 200;

async function attempt(publish: PublishWrap, url: string, wrap: NostrEvent, signal: AbortSignal): Promise<Attempt> {
  try {
    await publish(url, wrap, signal);
    return { url, accepted: true };
  } catch (error) {
    if (isDuplicateRefusal(error)) return { url, accepted: true };
    // Past the deadline it is silence (a socket that never opened included), not a refusal.
    if (signal.aborted) return { url, accepted: false };
    const reason = error instanceof Error ? error.message.trim() : "";
    return { url, accepted: false, reason: reason ? reason.slice(0, MAX_REASON_CHARS) : undefined };
  }
}

/**
 * Publish one recipient's wrap to their inbox relays and to `elsewhere` (for someone with no
 * inbox), answering apart whether it was stored anywhere and whether it reached the inbox.
 */
export function deliverWrap(
  publish: PublishWrap,
  wrap: NostrEvent,
  recipient: string,
  inbox: readonly string[],
  elsewhere: readonly string[],
  signal: AbortSignal,
): WrapDelivery {
  const attempts = new Map<string, Promise<Attempt>>();
  for (const url of [...inbox, ...elsewhere]) {
    if (!attempts.has(url)) attempts.set(url, attempt(publish, url, wrap, signal));
  }
  const inboxAttempts = [...new Set(inbox)].map((url) => attempts.get(url)!);
  const stored = anyAccepted([...attempts.values()]);
  // A caller after the inbox alone (a retry) leaves it unread.
  stored.catch(() => undefined);
  return {
    stored,
    inbox: inboxAttempts.length === 0
      ? Promise.resolve({ pubkey: recipient, cause: "no-inbox" })
      : inboxOutcome(recipient, inboxAttempts),
  };
}

/** The most NIP-13 work mined for an inbox unasked: the highest the PoW setting offers. */
export const MAX_INBOX_POW = 20;

/** NIP-01's prefix for a refusal over proof of work. */
const POW_REFUSAL = /^pow\s*:/i;

/**
 * Work to mine into a recipient's wrap before the first try, given each inbox relay's stored
 * NIP-11 floor: only when every one is known to ask more than `minedAnyway` (a relay that
 * never said is tried as it is), and then the cheapest ask, which lands it on one of them.
 */
export function upfrontPow(floors: readonly (number | undefined)[], minedAnyway: number): number {
  if (floors.length === 0) return 0;
  let cheapest = Infinity;
  for (const floor of floors) {
    if (floor === undefined || floor <= minedAnyway) return 0;
    cheapest = Math.min(cheapest, floor);
  }
  return cheapest <= MAX_INBOX_POW ? cheapest : 0;
}

export interface PowRetry {
  /** What a relay's NIP-11 document asks now; undefined when it can't be read. */
  floorOf: (url: string) => Promise<number | undefined>;
  /** The same seal in a fresh wrap, mined to at least `difficulty`. */
  rewrap: (difficulty: number) => Promise<NostrEvent>;
  /** The difficulty the refused wrap was mined to. */
  minedTo: number;
}

/**
 * A miss whose inbox relays refused for proof of work, sent once more in a wrap mined to the
 * cheapest of their asks (within {@link MAX_INBOX_POW}) to the relays it satisfies. Undefined
 * once one of them takes it; otherwise the miss, with those relays' new answers.
 */
export async function retryForPow(
  miss: RecipientMiss,
  publish: PublishWrap,
  retry: PowRetry,
  timeoutMs: number,
): Promise<RecipientMiss | undefined> {
  if (miss.cause !== "refused") return miss;
  const asked = miss.refusals.filter(({ reason }) => reason !== undefined && POW_REFUSAL.test(reason));
  if (asked.length === 0) return miss;
  const floors = await Promise.all(asked.map(({ url }) => retry.floorOf(url).catch(() => undefined)));
  const payable = asked
    .map(({ url }, index) => ({ url, floor: floors[index] }))
    .filter((relay): relay is { url: string; floor: number } =>
      relay.floor !== undefined && relay.floor > retry.minedTo && relay.floor <= MAX_INBOX_POW);
  if (payable.length === 0) return miss;
  const difficulty = Math.min(...payable.map(({ floor }) => floor));
  const wrap = await retry.rewrap(difficulty);
  const targets = payable.filter(({ floor }) => floor <= difficulty).map(({ url }) => url);
  const after = await deliverWrap(publish, wrap, miss.pubkey, targets, [], AbortSignal.timeout(timeoutMs)).inbox;
  if (!after) return undefined;
  const again = new Map(after.cause === "refused" ? after.refusals.map((refusal) => [refusal.url, refusal]) : []);
  return { ...miss, refusals: miss.refusals.map((refusal) => again.get(refusal.url) ?? refusal) };
}

/** NIP-42's prefix for a refusal until the connection authenticates. */
const AUTH_REFUSAL = /^auth-required\s*:/i;

/**
 * A miss whose inbox relays stayed silent or asked for AUTH, offered the same wrap once more
 * through `publishAfterAuth`, which waits out the connection's NIP-42 handshake first. A
 * signer that prompts (Amber, a bunker) can take longer to sign the AUTH than a send waits,
 * while the relay takes the wrap once it does; a duplicate counts as delivered. Undefined
 * once one of them has it; otherwise the miss, with their new answers.
 */
export async function retryAfterAuth(
  miss: RecipientMiss,
  wrap: NostrEvent,
  publishAfterAuth: PublishWrap,
  timeoutMs: number,
): Promise<RecipientMiss | undefined> {
  if (miss.cause !== "refused") return miss;
  const targets = miss.refusals
    .filter(({ reason }) => reason === undefined || AUTH_REFUSAL.test(reason))
    .map(({ url }) => url);
  if (targets.length === 0) return miss;
  const after = await deliverWrap(publishAfterAuth, wrap, miss.pubkey, targets, [], AbortSignal.timeout(timeoutMs)).inbox;
  if (!after) return undefined;
  const again = new Map(after.cause === "refused" ? after.refusals.map((refusal) => [refusal.url, refusal]) : []);
  return { ...miss, refusals: miss.refusals.map((refusal) => again.get(refusal.url) ?? refusal) };
}

/** The recipients whose inbox missed, once every delivery's inbox has answered. */
export async function missedInboxes(deliveries: readonly WrapDelivery[]): Promise<RecipientMiss[]> {
  const outcomes = await Promise.all(deliveries.map((delivery) => delivery.inbox));
  return outcomes.filter((miss): miss is RecipientMiss => miss !== undefined);
}

/** `NPool.event`'s rule: done at the first relay that takes it, and nothing to refuse with no relay at all. */
function anyAccepted(attempts: Promise<Attempt>[]): Promise<void> {
  if (attempts.length === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let left = attempts.length;
    let firstReason: string | undefined;
    for (const pending of attempts) {
      void pending.then(({ accepted, reason }) => {
        if (accepted) return resolve();
        firstReason ??= reason;
        if (--left === 0) reject(new Error(firstReason ?? "No relay accepted the wrap"));
      });
    }
  });
}

function inboxOutcome(pubkey: string, attempts: Promise<Attempt>[]): Promise<RecipientMiss | undefined> {
  return new Promise((resolve) => {
    let left = attempts.length;
    for (const pending of attempts) {
      void pending.then(({ accepted }) => {
        if (accepted) return resolve(undefined);
        if (--left > 0) return;
        void Promise.all(attempts).then((all) =>
          resolve({
            pubkey,
            cause: "refused",
            refusals: all.map(({ url, reason }) => (reason === undefined ? { url } : { url, reason })),
          }),
        );
      });
    }
  });
}

const misses = new BoundedMap<string, InboxMiss>({
  name: "dm17:inboxMisses",
  max: 200,
  maxSize: 400_000,
  sizeOf: (miss) => JSON.stringify(miss).length,
});

/** One per mounted DM thread, removed on unmount. */
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function keyOf(self: string, rumorId: string): string {
  return `${self}:${rumorId}`;
}

export function readInboxMiss(self: string, rumorId: string): InboxMiss | undefined {
  return misses.peek(keyOf(self, rumorId));
}

/** What a send's inbox delivery came to: a miss, or nothing, which clears an earlier one. */
export function noteInboxMiss(self: string, rumorId: string, miss: InboxMiss | undefined): void {
  const key = keyOf(self, rumorId);
  if (miss) misses.set(key, miss);
  else if (!misses.delete(key)) return;
  changed();
}

/** Marks a miss as being retried and returns it; undefined when there is none or a retry is already out. */
export function claimInboxRetry(self: string, rumorId: string): InboxMiss | undefined {
  const miss = readInboxMiss(self, rumorId);
  if (!miss || miss.retrying) return undefined;
  noteInboxMiss(self, rumorId, { ...miss, retrying: true });
  return miss;
}

export function subscribeInboxMisses(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever a miss is noted or cleared, for `useSyncExternalStore`. */
export function inboxMissesVersion(): number {
  return version;
}
