/**
 * A relay's `OK false` reasons (NIP-01 machine-readable prefixes) that sending the
 * same event again can't change: the event is malformed for that relay (too large,
 * say), or its author, kind or proof of work isn't taken there. Retrying one only
 * resends it forever, so a publish settles such a relay instead of queueing it.
 * `rate-limited:`, `error:`, `auth-required:` and timeouts stay retryable.
 */
const FINAL = /^(invalid|blocked|restricted|pow|mute)\s*:/i;

/** The relay already holds the event, which is what a publish wanted. */
const DUPLICATE = /^duplicate\s*:/i;

function reasonOf(error: unknown): string {
  if (error instanceof Error) return error.message.trim();
  return typeof error === "string" ? error.trim() : "";
}

export function isFinalRefusal(error: unknown): boolean {
  return FINAL.test(reasonOf(error));
}

export function isDuplicateRefusal(error: unknown): boolean {
  return DUPLICATE.test(reasonOf(error));
}
