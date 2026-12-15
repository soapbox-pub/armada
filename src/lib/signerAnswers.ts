/**
 * What a signer's failure says about asking it again. A decline is the user's
 * answer, so it isn't put to them again soon. Anything else (a timeout, no
 * connection) can't tell a signer that was away from a prompt left unanswered,
 * so it is asked again once the signer is seen answering, not on a timer.
 */

/**
 * The user (or a rule they set) said no: NIP-07's `NotAllowedError` (Din, Tenna),
 * a NIP-46 bunker's error reply (`Nip46Signer`), a NIP-55 signer's `REJECTED`
 * (`ArmadaSignerPlugin`).
 */
export function isSignerDecline(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === "NotAllowedError" || name === "BunkerResponseError" || code === "REJECTED";
}

let answeredAt = 0;

/** A decrypt the signer itself answered (not one served from the cache). */
export function noteSignerAnswered(nowMs = Date.now()): void {
  answeredAt = nowMs;
}

/** When the signer last answered a decrypt, 0 for not this session. */
export function signerAnsweredAt(): number {
  return answeredAt;
}
