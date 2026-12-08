/**
 * Whether a NIP-17 wrap reached its recipient's inbox: the kind-10050 relays their app
 * reads DMs from. Every wrap also goes to the sender's own DM relays, so a send that some
 * relay stored can still have missed the only place the recipient looks.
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
 * Publish one recipient's wrap to their inbox relays and to `own` (the sender's DM relays, a
 * fallback copy), answering apart whether it was stored anywhere and whether it reached the inbox.
 */
export function deliverWrap(
  publish: PublishWrap,
  wrap: NostrEvent,
  recipient: string,
  inbox: readonly string[],
  own: readonly string[],
  signal: AbortSignal,
): WrapDelivery {
  const attempts = new Map<string, Promise<Attempt>>();
  for (const url of [...inbox, ...own]) {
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
