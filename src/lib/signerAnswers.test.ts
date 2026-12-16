import { describe, expect, it } from "vitest";

import { isDecryptFailureResult, isExtensionDecline, isSignerDecline, RelayRefusedError } from "@/lib/signerAnswers";

/** What each extension rejects with when the user says no, from its source. */
const DECLINES: Array<[string, unknown]> = [
  ["nos2x", new Error("nos2x: denied")],
  ["nos2x-fox", new Error("nos2x-fox: Insufficient permissions, required 20")],
  ["Aka Profiles", new Error("aka-profiles: denied")],
  ["Keys.band", new Error("keys.band: User rejected the request")],
  ["Alby", new Error("User rejected")],
  ["Alby, prompt closed", new Error("Prompt was closed")],
  ["Alby, blocked", new Error("permission denied")],
  ["Alby, enable rejected", new Error("window.nostr call cancelled (rejecting further window.nostr calls until the next reload)")],
  ["Blockcore", new Error('Insufficient permissions, required "nostr.decrypt".')],
  ["Signum XT", new Error("[signum-xt-wallet][Nostr Error] Permission not granted")],
  ["nostrame", new Error("Nostrame: denied")],
  ["Nostash (resolves undefined)", new Error("NIP-44 decryption failed: expected string result, got undefined")],
  ["Bunker46", new Error("Permission denied")],
  ["bark", new Error("Request denied by user.")],
  ["bark, policy", new Error("Request denied by policy.")],
  ["Sidecar", new Error("You rejected this request")],
  ["Sidecar, blocked site", new Error("This site is blocked in Sidecar")],
  ["nowser", "Forbid"],
  // Recorded from the published builds driven in a browser.
  ["Soapbox Signer", new Error("User denied permission")],
  ["Soapbox Signer, popup closed", new Error("Popup closed by user")],
  ["Ditto", new Error("User rejected the request.")],
  ["Ditto, after a no", new Error("Permission prompt was dismissed. Refresh the page or try again from a user gesture.")],
  ["Ditto, an account not yet connected", new Error("User activation required: call window.nostr.* directly from a user gesture (e.g. inside a click handler) the first time a site connects.")],
  // NIP-46 error replies, through Nip46Signer, from each signer's source.
  ["Amber over NIP-46", bunkerError("user rejected")],
  ["Amber, an expired connection", bunkerError("no permission")],
  ["Clave", bunkerError("user rejected")],
  ["nsec.app", bunkerError("Not authorized")],
  ["Aegis", bunkerError("unauthorized")],
  ["nowser over NIP-46", bunkerError("forbid")],
  ["Primal", bunkerError("User rejected this request.")],
  // NIP-55, through ArmadaSignerPlugin.
  ["Amber, rejected", Object.assign(new Error("Rejected by signer"), { code: "REJECTED" })],
  ["Amber, its screen left unanswered", Object.assign(new Error("Signer closed without answering"), { code: "CANCELLED" })],
];

/** Failures: the signer may answer later, so these are asked again. */
const FAILURES: Array<[string, unknown]> = [
  ["timeout", new DOMException("Your signer extension didn't answer.", "TimeoutError")],
  ["Bunker46 offline", new Error("Not connected to signer. Connect in the extension popup.")],
  ["bark timeout", new Error("Approval timed out.")],
  ["Sidecar locked", new Error("Sidecar is locked")],
  ["Alby locked", new Error("Password is not set")],
  ["nostrame locked", new Error("Nostrame: vault is locked, please unlock it first")],
  ["junk ciphertext", new Error("invalid MAC")],
  ["no key", new Error("nos2x: no private key found")],
  // Recorded with the bunker stopped.
  ["Bunker46, bunker offline", new Error("All promises were rejected")],
  ["bark, bunker offline", new Error('Signer relay refused the request: 127.0.0.1 said "mute: no one was listening for this". Your signer may not hear requests until that relay accepts them.')],
  // A bunker's error reply that isn't the user's no.
  ["Amber, device locked", bunkerError("Amber is locked. Unlock your device and try again.")],
  ["Amber, a method it lacks", bunkerError("Unrecognized method: get_relays")],
  ["Clave, a method it lacks", bunkerError("Unsupported method: get_relays")],
  ["Clave, a bad ciphertext", bunkerError("nip44_decrypt failed: The operation couldn't be completed.")],
  ["nsec.app, a bad ciphertext", bunkerError("invalid MAC")],
  ["Amber, a bad v3 ciphertext", bunkerError("could not decrypt the message")],
  ["Primal, a bad ciphertext", bunkerError("Failed to run nip44 decryption. Reason: invalid MAC")],
  ["a NIP-55 signer that couldn't open", Object.assign(new Error("Could not open the signer app"), { code: "FAILED" })],
];

/** What Nip46Signer throws for a bunker's error reply. */
function bunkerError(message: string) {
  return Object.assign(new Error(message), { name: "BunkerResponseError" });
}

describe("isDecryptFailureResult", () => {
  it("reads Amber's and Aegis's failed-decrypt answers as failures, not plaintext", () => {
    expect(isDecryptFailureResult("Could not decrypt the message", "nip44")).toBe(true);
    expect(isDecryptFailureResult("Could not decrypt the message", "nip04")).toBe(true);
    expect(isDecryptFailureResult("", "nip44")).toBe(true);
    expect(isDecryptFailureResult("", "nip04")).toBe(false);
    expect(isDecryptFailureResult('{"frags":1}', "nip44")).toBe(false);
  });
});

describe("isSignerDecline", () => {
  it.each(DECLINES)("reads %s's no as a no", (_name, error) => {
    expect(isSignerDecline(error)).toBe(true);
  });

  it("reads an extension's own wording without a name or code", () => {
    expect(isExtensionDecline(new Error("nos2x: denied"))).toBe(true);
    expect(isExtensionDecline("Forbid")).toBe(true);
  });

  it.each(FAILURES)("reads %s as a failure", (_name, error) => {
    expect(isSignerDecline(error)).toBe(false);
  });

  it("reads a relay's NIP-01 refusal as a failure, though its words match an extension's no", () => {
    for (const reason of ["blocked: pubkey not on the allowlist", "restricted: not authorized to write"]) {
      expect(isExtensionDecline(new Error(reason))).toBe(true);
      expect(isSignerDecline(new RelayRefusedError(reason))).toBe(false);
    }
  });

  it("keeps the named declines", () => {
    expect(isSignerDecline(new DOMException("User rejected the request", "NotAllowedError"))).toBe(true);
    expect(isSignerDecline({ code: "REJECTED", message: "Rejected by signer" })).toBe(true);
  });
});
