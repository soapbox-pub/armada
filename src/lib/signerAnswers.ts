/**
 * What a signer's failure says about asking it again. A decline is the user's
 * answer, so it isn't put to them again soon. Anything else (a timeout, no
 * connection) can't tell a signer that was away from a prompt left unanswered,
 * so it is asked again once the signer is seen answering, not on a timer.
 */

/**
 * The user (or a rule they set) said no. Structured where a signer says so:
 * NIP-07's `NotAllowedError` (Din, Tenna), a NIP-55 signer's `REJECTED`, or
 * `CANCELLED` for its screen left without an answer (`ArmadaSignerPlugin`).
 * Otherwise by wording ({@link isExtensionDecline}), which is all a NIP-46 error
 * reply has: a bunker also replies with an error for a device locked, a method
 * it lacks or a message it couldn't decrypt, none of them a no.
 */
export function isSignerDecline(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const { name, code } = error as { name?: unknown; code?: unknown };
    if (name === "NotAllowedError" || code === "REJECTED" || code === "CANCELLED") return true;
    // A relay's words, not the signer's: "blocked:" and "restricted: not authorized" are NIP-01 OK prefixes.
    if (name === RELAY_REFUSED) return false;
  }
  return isExtensionDecline(error);
}

const RELAY_REFUSED = "RelayRefusedError";

/** Every relay refused to carry a NIP-46 request (NIP-01 `OK false`): the signer never saw it. */
export class RelayRefusedError extends Error {
  override name = RELAY_REFUSED;
}

/**
 * A no in a signer's own words, a plain `Error` (or bare string) being all most
 * give. NIP-07: nos2x/nos2x-fox/Aka/nostrame/Alby/Blockcore/Signum ("denied",
 * "User rejected", "Insufficient permissions", "Permission not granted", "Prompt
 * was closed"), Bunker46 and bark ("Permission denied", "Request denied"), Sidecar
 * ("You rejected", "blocked"), Soapbox Signer ("Popup closed by user"), Ditto
 * ("prompt was dismissed", and "User activation required" until a click), nowser
 * ("Forbid"); Nostash resolves `undefined`, which `NBrowserSigner` reports as no
 * string result. NIP-46 replies: Amber and Clave ("user rejected"), nsec.app ("Not
 * authorized"), Aegis ("unauthorized"), nowser ("forbid"), Primal ("User rejected
 * this request."). A bare "rejected" is not one: Bunker46 reports its bunker
 * offline as "All promises were rejected".
 */
export function isExtensionDecline(error: unknown): boolean {
  const text = typeof error === "string"
    ? error
    : typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : undefined;
  if (text === undefined) return false;
  return /\b(denied|(user|you) rejected|forbid|not granted|not authorized|unauthorized|no permission|insufficient permissions|blocked|cancell?ed|prompt was closed|closed by (the )?user|prompt was dismissed|user activation required)\b/i.test(text)
    || /expected string result, got undefined/.test(text);
}

/**
 * Some signers answer a decrypt they couldn't do as if it worked: Amber with the
 * text "Could not decrypt the message" (NIP-55, and over NIP-46 on a remembered
 * grant), Aegis with an empty string (NIP-46). NIP-44 plaintext is never empty.
 * Taken as plaintext, it is cached and read as a message or a broken list.
 */
export function isDecryptFailureResult(plaintext: string, version: "nip04" | "nip44"): boolean {
  return /^could not decrypt the message$/i.test(plaintext) || (version === "nip44" && plaintext === "");
}

/** What a signer's decrypt-failure answer is rethrown as: a failure, not a no. */
export function signerCouldNotDecrypt(): Error {
  return new Error("The signer couldn't decrypt this message");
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
