/**
 * The delivery blobs this session found won't open (Vector `OpenedHistory`,
 * `OpenedDeliveries`): anyone holding the root can put junk at a member's locator,
 * and every poll would otherwise spend a decrypt, a signer prompt for a bunker, on it.
 * A refusal is forgotten after an hour, so a signer that was only unreachable is asked again.
 */

import { signerAnsweredAt } from "@/lib/signerAnswers";

const RETRY_MS = 60 * 60_000;
/**
 * A blob the signer failed on (not declined, not junk) is asked again sooner, but
 * only once the signer has answered a decrypt since: a timeout can't tell a signer
 * that was away from a prompt the user left, and only the first should be re-asked.
 * Never sooner than this, so a prompt that keeps being ignored isn't put up each poll.
 */
export const SIGNER_RETRY_MS = 5 * 60_000;
const CAP = 4096;
const refused = new Map<string, { at: number; awaitSigner: boolean }>();

const keyOf = (purpose: string, deliverer: string, wrapped: string) => `${purpose}\u0000${deliverer}\u0000${wrapped}`;

/** Whether this blob is still passed over for `purpose`. */
export function refusedBefore(purpose: string, deliverer: string, wrapped: string, nowMs = Date.now()): boolean {
  const entry = refused.get(keyOf(purpose, deliverer, wrapped));
  if (!entry) return false;
  if (nowMs - entry.at >= RETRY_MS) return false;
  return !(entry.awaitSigner && nowMs - entry.at >= SIGNER_RETRY_MS && signerAnsweredAt() > entry.at);
}

/** `awaitSigner`: the signer failed rather than declined, so it is asked again once it answers. */
export function noteRefused(purpose: string, deliverer: string, wrapped: string, nowMs = Date.now(), awaitSigner = false): void {
  if (refused.size >= CAP) refused.delete(refused.keys().next().value as string);
  refused.set(keyOf(purpose, deliverer, wrapped), { at: nowMs, awaitSigner });
}

/** For logout and tests. */
export function clearRefusedBlobs(): void {
  refused.clear();
}

/** Ask about a blob again: a retry the member asked for, once the signer may be back. */
export function forgetRefused(purpose: string, deliverer: string, wrapped: string): void {
  refused.delete(keyOf(purpose, deliverer, wrapped));
}
