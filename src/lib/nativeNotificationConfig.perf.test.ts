import { describe, expect, it, vi } from "vitest";

import type { NativeConfigurePayload } from "@/lib/nativeNotifications";

/**
 * What configuring the Android service costs the WebView through a sync: the first
 * configure, then twenty where only the DM roster moved (as during a history walk),
 * with a health poll every 15s between them. Before: each effect run built and
 * stringified the whole payload to dedupe it (the health poll re-ran it too), and
 * each change crossed the bridge whole, Concord plane per channel. Now: the Concord
 * plane is encoded once, planes are fingerprinted once per object, and a change
 * sends only its plane.
 */
const sent = vi.hoisted(() => ({ bytes: 0, calls: 0, rev: 0 }));
vi.mock("@/lib/nativeNotifications", () => ({
  ArmadaNotification: {
    configure: async (payload: Record<string, unknown>) => {
      sent.calls++;
      // Capacitor serializes the options to cross the bridge.
      sent.bytes += JSON.stringify(payload).length;
      sent.rev++;
      return { rev: sent.rev };
    },
  },
}));

const { configureNative, resetNativeConfigState } = await import("@/lib/nativeNotificationConfig");
const { encodeNativeConcordConfig } = await import("@/lib/nativeConcordConfig");
const { concordSubsFixture } = await import("@/test/concordSubsFixture");

const ME = "ab".repeat(32);
const roster = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(64, "0"));

function basePayload(): Omit<NativeConfigurePayload, "concord"> {
  return {
    enabled: true, locale: "en", userPubkey: ME,
    groupPlaneReady: true, dmRelayPlaneReady: true, dmRosterPlaneReady: true,
    concordPlaneReady: true, gitPlaneReady: true, policyPlaneReady: true,
    relayUrls: ["wss://groups.example"], dmRelays: ["wss://dm.example"], selfRelays: ["wss://self.example"],
    dmStrangerFilter: { communityPeers: roster(2450) } as unknown as NativeConfigurePayload["dmStrangerFilter"],
    signer: { type: "key", sk: "11".repeat(32) },
  };
}

describe("native config through a sync", () => {
  it("costs a fraction of the bytes and time it did", async () => {
    const subs = concordSubsFixture();
    const base = basePayload();
    const STEPS = 20;
    const POLLS = 8; // a health poll every 15s over the window

    // Before: the whole payload stringified on every effect run, and sent whole on a change.
    let legacyBytes = 0;
    let legacyRuns = 0;
    const legacyStart = performance.now();
    let last = "";
    for (let step = 0; step <= STEPS; step++) {
      const payload = { ...base, dmKnownPeers: roster(100 + step), concordSubs: subs };
      for (let run = 0; run < (step < POLLS ? 2 : 1); run++) {
        legacyRuns++;
        const key = JSON.stringify(payload);
        if (key !== last) {
          last = key;
          legacyBytes += JSON.stringify(payload).length;
        }
      }
    }
    const legacyMs = performance.now() - legacyStart;

    // Now: the hook's memoized plane values, the sender's fingerprints, deltas.
    resetNativeConfigState();
    sent.bytes = 0;
    const start = performance.now();
    const concord = encodeNativeConcordConfig(subs);
    for (let step = 0; step <= STEPS; step++) {
      const dmKnownPeers = roster(100 + step);
      const payload = { ...base, dmKnownPeers, concord };
      // A health poll with nothing unhealthy no longer re-runs the configure effect.
      await configureNative(payload);
    }
    const ms = performance.now() - start;

    process.stdout.write(
      `\nBENCH native config, ${STEPS} roster changes: ` +
      `before ${(legacyBytes / 1048576).toFixed(1)} MB over ${legacyRuns} effect runs in ${legacyMs.toFixed(0)} ms; ` +
      `now ${(sent.bytes / 1048576).toFixed(2)} MB over ${sent.calls} configures in ${ms.toFixed(0)} ms\n`,
    );
    expect(sent.calls).toBe(STEPS + 1);
    expect(sent.bytes * 10).toBeLessThan(legacyBytes);
  });
});
