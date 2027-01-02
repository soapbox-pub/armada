import type { NostrEvent } from "@nostrify/nostrify";

import { BoundedMap } from "@/lib/boundedMap";
import { isSignerDecline, signerAnsweredAt } from "@/lib/signerAnswers";

/**
 * DM gift wraps the signer gave no plaintext for (a bunker that went away, a prompt
 * declined or left unanswered): kept out of the seen memo so they are asked again, and
 * held here so the DM list can say so and a click can ask at once. The conversation is
 * inside the encryption, so they can only be counted, not placed in a thread.
 */
const stuck = new BoundedMap<string, { self: string; wrap: NostrEvent; at: number; tries: number }>({
  name: "dm17-stuck-wraps",
  max: 256,
  maxSize: 2 * 1024 * 1024,
  sizeOf: (value) => value.wrap.content.length + 512,
});
/** Failed asks, the signer answering others between them, before only a click asks again: junk would be asked on every poll. */
const MAX_AUTO_TRIES = 3;
const listeners = new Set<() => void>();
let sig = 0;

function notify(): void {
  sig++;
  for (const listener of listeners) listener();
}

function keyOf(self: string, wrapId: string): string {
  return `${self}\u0000${wrapId}`;
}

/** nostr-tools' NIP-44 refusals: the ciphertext, not the signer, is at fault. */
const BAD_CIPHERTEXT = /invalid (mac|payload|padding|base64)|unknown encryption version|couldn't decrypt this message/i;

/**
 * Whether a decrypt that threw is worth asking again: only a signer elsewhere can be away.
 * A bunker's own error reply is an answer about this ciphertext, unless it is a no.
 */
export function signerMayAnswerLater(method: string | undefined, error: unknown): boolean {
  if (method === "nsec") return false;
  if (isSignerDecline(error)) return true;
  if ((error as { name?: unknown } | null)?.name === "BunkerResponseError") return false;
  const text = error instanceof Error ? error.message : String(error);
  return !BAD_CIPHERTEXT.test(text);
}

/** Hold a wrap the signer didn't open. `declined` is the user's no, so only a click asks again. */
export function noteStuckWrap(self: string, wrap: NostrEvent, declined = false, nowMs = Date.now()): void {
  const held = stuck.peek(keyOf(self, wrap.id));
  // A signer that has answered nothing since is still away: that says nothing about this wrap.
  const tries = declined ? MAX_AUTO_TRIES : !held ? 1 : held.tries + (signerAnsweredAt() > held.at ? 1 : 0);
  stuck.set(keyOf(self, wrap.id), { self, wrap, at: nowMs, tries });
  notify();
}

export function clearStuckWrap(self: string, wrapId: string): void {
  if (stuck.delete(keyOf(self, wrapId))) notify();
}

export function isStuckWrap(self: string, wrapId: string): boolean {
  return stuck.peek(keyOf(self, wrapId)) !== undefined;
}

/** A background scan leaves a stuck wrap alone until the signer has answered something since, and for good past its tries. */
export function waitsOnSigner(self: string, wrapId: string): boolean {
  const entry = stuck.peek(keyOf(self, wrapId));
  return entry !== undefined && (entry.tries >= MAX_AUTO_TRIES || signerAnsweredAt() <= entry.at);
}

export function stuckWrapsFor(self: string): NostrEvent[] {
  const out: NostrEvent[] = [];
  for (const entry of stuck.values()) if (entry.self === self) out.push(entry.wrap);
  return out;
}

export function subscribeStuckWraps(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function stuckWrapsSig(): number {
  return sig;
}

/** For tests. */
export function resetStuckWraps(): void {
  stuck.clear();
  notify();
}
