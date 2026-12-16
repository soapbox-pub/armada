/**
 * What a signer's failure says about asking it again. A decline is the user's
 * answer, so it isn't put to them again soon. Anything else (a timeout, no
 * connection) can't tell a signer that was away from a prompt left unanswered,
 * so it is asked again once the signer is seen answering, not on a timer.
 */

/**
 * The user (or a rule they set) said no: NIP-07's `NotAllowedError` (Din, Tenna),
 * a NIP-46 bunker's error reply (`Nip46Signer`), a NIP-55 signer's `REJECTED`
 * (`ArmadaSignerPlugin`), or an extension's own wording ({@link isExtensionDecline}).
 */
export function isSignerDecline(error: unknown): boolean {
  if (isExtensionDecline(error)) return true;
  if (typeof error !== "object" || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === "NotAllowedError" || name === "BunkerResponseError" || code === "REJECTED";
}

/**
 * Every other NIP-07 extension says no with a plain `Error` (or a bare string)
 * whose text is all there is: nos2x/nos2x-fox/Aka/nostrame/Alby/Blockcore/Signum
 * ("denied", "User rejected", "Insufficient permissions", "Permission not granted",
 * "Prompt was closed"), Bunker46 and bark ("Permission denied", "Request denied"),
 * Sidecar ("You rejected", "blocked"), Soapbox Signer ("Popup closed by user"),
 * Ditto ("prompt was dismissed", and "User activation required" until a click),
 * nowser ("Forbid"); Nostash resolves `undefined`, which `NBrowserSigner` reports
 * as no string result. A bare "rejected" is not one: Bunker46 reports its bunker
 * offline as "All promises were rejected".
 */
export function isExtensionDecline(error: unknown): boolean {
  const text = typeof error === "string"
    ? error
    : typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : undefined;
  if (text === undefined) return false;
  return /\b(denied|(user|you) rejected|forbid|not granted|insufficient permissions|blocked|cancell?ed|prompt was closed|closed by (the )?user|prompt was dismissed|user activation required)\b/i.test(text)
    || /expected string result, got undefined/.test(text);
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
