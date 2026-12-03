import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NativeConfigurePayload } from "@/lib/nativeNotifications";

/** The plugin's side of the protocol: a stored revision, and `stale` for a delta on any other. */
const plugin = vi.hoisted(() => ({
  rev: 0,
  answers: true,
  calls: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/nativeNotifications", () => ({
  ArmadaNotification: {
    configure: vi.fn(async (payload: Record<string, unknown>) => {
      plugin.calls.push(payload);
      if (!plugin.answers) return undefined;
      if (payload.delta && payload.base !== plugin.rev) return { stale: true };
      plugin.rev++;
      return { rev: plugin.rev };
    }),
  },
}));

const { configureNative, resetNativeConfigState, CONFIG_PLANES } = await import("@/lib/nativeNotificationConfig");

const ME = "ab".repeat(32);
function payload(overrides: Partial<NativeConfigurePayload> = {}): NativeConfigurePayload {
  return {
    enabled: true,
    locale: "en",
    userPubkey: ME,
    groupPlaneReady: true,
    dmRelayPlaneReady: true,
    dmRosterPlaneReady: true,
    concordPlaneReady: true,
    gitPlaneReady: true,
    policyPlaneReady: true,
    relayUrls: ["wss://groups.example"],
    dmRelays: ["wss://dm.example"],
    dmFollows: [],
    selfRelays: ["wss://self.example"],
    concord: { v: 3, sets: [[]], communities: [], channels: [] },
    gitSubs: [],
    signer: { type: "key", sk: "11".repeat(32) },
    ...overrides,
  };
}

describe("configureNative", () => {
  beforeEach(() => {
    resetNativeConfigState();
    plugin.rev = 0;
    plugin.answers = true;
    plugin.calls.length = 0;
  });

  it("sends the first configure whole, and an identical one not at all", async () => {
    const p = payload();
    await configureNative(p);
    await configureNative(p);
    await configureNative({ ...p });
    expect(plugin.calls).toHaveLength(1);
    expect(plugin.calls[0].delta).toBeUndefined();
  });

  it("sends only the changed planes, against the confirmed revision", async () => {
    const p = payload();
    await configureNative(p);
    const concord = { v: 3 as const, sets: [["cd".repeat(32)]], communities: [], channels: [] as never[] };
    await configureNative({ ...p, concord, dmRelays: ["wss://dm2.example"] });
    expect(plugin.calls).toHaveLength(2);
    const delta = plugin.calls[1];
    expect(delta).toMatchObject({ delta: true, base: 1, planes: ["dmRelays", "concord"], enabled: true, userPubkey: ME });
    expect(delta.dmRelays).toEqual(["wss://dm2.example"]);
    expect(delta.concord).toBe(concord);
    // Other planes are absent, so the plugin leaves them as stored.
    for (const key of ["relayUrls", "selfRelays", "signer", "gitSubs", "dmFollows"]) expect(delta).not.toHaveProperty(key);
  });

  it("resends a plane whose readiness flag changed", async () => {
    await configureNative(payload());
    await configureNative(payload({ concordPlaneReady: false }));
    expect(plugin.calls[1].planes).toEqual(["concord"]);
  });

  it("answers a stale revision with a whole configure", async () => {
    await configureNative(payload());
    plugin.rev = 7; // the service rewrote a plane (a Git ticket root) and moved the revision
    await configureNative(payload({ dmRelays: [] }));
    expect(plugin.calls).toHaveLength(3);
    expect(plugin.calls[1]).toMatchObject({ delta: true, base: 1 });
    expect(plugin.calls[2].delta).toBeUndefined();
    expect(plugin.calls[2].relayUrls).toEqual(["wss://groups.example"]);
    // …and later deltas build on the new revision.
    await configureNative(payload({ dmRelays: ["wss://x"] }));
    expect(plugin.calls[3]).toMatchObject({ delta: true, base: 8, planes: ["dmRelays"] });
  });

  it("sends whole to another account, and on a forced repair", async () => {
    await configureNative(payload());
    await configureNative(payload({ userPubkey: "cd".repeat(32) }));
    expect(plugin.calls[1].delta).toBeUndefined();
    await configureNative(payload({ userPubkey: "cd".repeat(32) }), true);
    expect(plugin.calls).toHaveLength(3);
    expect(plugin.calls[2].delta).toBeUndefined();
  });

  it("always sends whole to a plugin that answers no revision", async () => {
    plugin.answers = false;
    await configureNative(payload());
    await configureNative(payload({ dmRelays: [] }));
    expect(plugin.calls.map((c) => c.delta)).toEqual([undefined, undefined]);
  });

  it("dedupes a repeated disable, and sends whole after one", async () => {
    await configureNative(payload());
    await configureNative({ enabled: false, locale: "en" });
    await configureNative({ enabled: false, locale: "en" });
    await configureNative(payload());
    expect(plugin.calls.map((c) => [c.enabled, c.delta])).toEqual([[true, undefined], [false, undefined], [true, undefined]]);
  });

  it("names every payload key in exactly the planes the plugin stores it with", () => {
    const keys = Object.values(CONFIG_PLANES).flat();
    // The level policy and left communities govern both merging planes.
    expect(keys.filter((k) => k === "concordLevels")).toHaveLength(2);
    expect(keys.filter((k) => k === "concordLeftCommunities")).toHaveLength(2);
    expect(new Set(keys.filter((k) => k !== "concordLevels" && k !== "concordLeftCommunities")).size)
      .toBe(keys.length - 4);
  });
});
