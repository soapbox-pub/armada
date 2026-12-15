import { describe, expect, it } from "vitest";

import { isExtensionDecline, isSignerDecline } from "@/lib/signerAnswers";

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
];

describe("isSignerDecline", () => {
  it.each(DECLINES)("reads %s's no as a no", (_name, error) => {
    expect(isExtensionDecline(error)).toBe(true);
    expect(isSignerDecline(error)).toBe(true);
  });

  it.each(FAILURES)("reads %s as a failure", (_name, error) => {
    expect(isSignerDecline(error)).toBe(false);
  });

  it("keeps the named declines", () => {
    expect(isSignerDecline(new DOMException("User rejected the request", "NotAllowedError"))).toBe(true);
    expect(isSignerDecline({ code: "REJECTED", message: "Rejected by signer" })).toBe(true);
  });
});
