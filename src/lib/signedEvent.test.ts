import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate } from "nostr-tools/pure";
import { describe, expect, it } from "vitest";

import { assertSignedBy, signAs } from "@/lib/signedEvent";

const sk = generateSecretKey();
const pubkey = getPublicKey(sk);
const template = { kind: 62, content: "", tags: [["relay", "ALL_RELAYS"]], created_at: 1_700_000_000 };

describe("signAs", () => {
  it("returns an event the expected account signed", async () => {
    const event = await signAs({ signEvent: async (t: EventTemplate) => finalizeEvent(t, sk) }, pubkey, template);
    expect(event.pubkey).toBe(pubkey);
  });

  it("refuses an event another account signed", async () => {
    const other = generateSecretKey();
    await expect(signAs({ signEvent: async (t: EventTemplate) => finalizeEvent(t, other) }, pubkey, template)).rejects.toThrow(/different account/);
  });

  it("refuses a bad signature, a changed event or another kind", async () => {
    const good = finalizeEvent(template, sk);
    expect(() => assertSignedBy({ ...good, sig: "00".repeat(64) }, pubkey)).toThrow(/doesn't verify/);
    expect(() => assertSignedBy({ ...good, content: "x" }, pubkey)).toThrow(/doesn't verify/);
    expect(() => assertSignedBy(finalizeEvent({ ...template, kind: 5 }, sk), pubkey, 62)).toThrow(/doesn't verify/);
  });
});
