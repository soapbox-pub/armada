import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { OpenedChat } from "@/concord/lib/chat";
import type { Community } from "@/concord/lib/types";

const h = vi.hoisted(() => ({
  releaseSweep: undefined as undefined | (() => void),
  backfillSignals: [] as AbortSignal[],
  blockSweep: true,
  rumors: [] as OpenedChat[],
}));

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: { query: async () => [] } }) }));
vi.mock("@/concord/hooks/useControlPlane", () => {
  const channels = [{ idHex: "aa".repeat(32), name: "general", isPrivate: false, streams: [] }];
  const folded = { incomplete: [], channels: new Map(), roster: { grants: [] }, metadata: undefined };
  return { useChannels: () => channels, useControlFold: () => ({ data: folded }) };
});
vi.mock("@/concord/hooks/useChannel", () => ({ useChatModeration: () => undefined }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "me" } }) }));
// The announcements Channel's rules: a non-poster is collapsed, an unvouched write held.
vi.mock("@/concord/hooks/useChannelRules", () => ({
  useChannelRules: () => () => ({
    collapse: (m: OpenedChat) => m.author !== "admin",
    hold: (m: OpenedChat) => m.author === "forged",
  }),
}));
vi.mock("@/hooks/useBlossomServers", () => ({ useBlossomServers: () => [] }));
vi.mock("@/hooks/useMediaPolicy", () => ({ useMediaPolicy: () => ({}) }));
vi.mock("@/concord/lib/planeSync", () => ({
  sweepControl: () => (h.blockSweep ? new Promise<void>((r) => { h.releaseSweep = r; }) : Promise.resolve()),
  controlSweepQuorum: () => true,
  controlSweepRelayReached: () => true,
  controlSweepTruncated: () => false,
}));
vi.mock("@/concord/lib/channelSync", () => ({
  backfillStore: async (_n: unknown, _r: unknown, _c: unknown, signal: AbortSignal) => {
    h.backfillSignals.push(signal);
    return { events: [], exhausted: true, failed: false };
  },
}));
vi.mock("@/concord/lib/rumorStore", () => ({
  queryChannelRumors: async () => h.rumors,
  writeRumors: async () => true,
}));

import { useHistoryAudit } from "@/concord/hooks/useHistoryAudit";

describe("useHistoryAudit unmount", () => {
  it("aborts the running audit, so nothing is backfilled after unmount", async () => {
    const community = { idHex: "cc".repeat(32), relays: ["wss://r"], name: "c" } as unknown as Community;
    const { result, unmount } = renderHook(() => useHistoryAudit(community));

    let done!: Promise<unknown>;
    act(() => { done = result.current.run({ embedAssets: false }); });
    await vi.waitFor(() => expect(h.releaseSweep).toBeDefined());

    unmount();
    h.releaseSweep!(); // the in-flight control sweep returns after unmount
    await expect(done).resolves.toBeUndefined();

    expect(h.backfillSignals).toEqual([]);
  });
});

describe("useHistoryAudit channel rules", () => {
  const post = (rumorId: string, author: string, ms: number): OpenedChat => ({
    rumorId,
    author,
    kind: 9,
    content: rumorId,
    tags: [],
    ms,
    createdAt: Math.floor(ms / 1000),
    channelIdHex: "aa".repeat(32),
    epoch: 0n,
  });

  it("leaves out the posts the Channel's timeline holds or collapses, but keeps the reader's own", async () => {
    h.blockSweep = false;
    const t0 = Date.now() - 60_000;
    h.rumors = [post("announcement", "admin", t0), post("outsider", "member", t0 + 1), post("forged", "forged", t0 + 2), post("mine", "me", t0 + 3)];
    const community = { idHex: "cc".repeat(32), relays: ["wss://r"], name: "c" } as unknown as Community;
    const { result } = renderHook(() => useHistoryAudit(community));

    let out: Awaited<ReturnType<typeof result.current.run>>;
    await act(async () => { out = await result.current.run({ embedAssets: false }); });

    expect(out!.model.channels[0].messages.map((m) => m.rumorId)).toEqual(["announcement", "mine"]);
  });
});
