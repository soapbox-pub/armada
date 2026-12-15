/**
 * The delivery blobs this session found won't open (Vector `OpenedHistory`,
 * `OpenedDeliveries`): anyone holding the root can put junk at a member's locator,
 * and every poll would otherwise spend a decrypt, a signer prompt for a bunker, on it.
 * A refusal is forgotten after an hour, so a signer that was only unreachable is asked again.
 */

const RETRY_MS = 60 * 60_000;
/** For a blob the signer failed on rather than one that opened to junk or was declined: it may be back soon. */
export const SIGNER_RETRY_MS = 5 * 60_000;
const CAP = 4096;
/** Until when each blob is passed over. */
const refused = new Map<string, number>();

const keyOf = (purpose: string, deliverer: string, wrapped: string) => `${purpose}\u0000${deliverer}\u0000${wrapped}`;

/** Whether this blob refused to open for `purpose` within its retry window. */
export function refusedBefore(purpose: string, deliverer: string, wrapped: string, nowMs = Date.now()): boolean {
  const until = refused.get(keyOf(purpose, deliverer, wrapped));
  return until !== undefined && nowMs < until;
}

export function noteRefused(purpose: string, deliverer: string, wrapped: string, nowMs = Date.now(), retryMs = RETRY_MS): void {
  if (refused.size >= CAP) refused.delete(refused.keys().next().value as string);
  refused.set(keyOf(purpose, deliverer, wrapped), nowMs + retryMs);
}

/** For logout and tests. */
export function clearRefusedBlobs(): void {
  refused.clear();
}

/** Ask about a blob again: a retry the member asked for, once the signer may be back. */
export function forgetRefused(purpose: string, deliverer: string, wrapped: string): void {
  refused.delete(keyOf(purpose, deliverer, wrapped));
}
