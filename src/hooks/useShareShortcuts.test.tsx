import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShareShortcutItem } from "@/lib/shareTarget";

const SELF = "a".repeat(64);
const PEER = "b".repeat(64);
const NAMELESS = "c".repeat(64);

const publishShortcuts = vi.fn<(opts: { shortcuts: ShareShortcutItem[] }) => Promise<{ published: number }>>(
  async () => ({ published: 1 }),
);
const ledger: { route: string; entry: { sentAt: number; label?: string; iconUrl?: string; space?: string } }[] = [];
const thumbs = new Map<string, { hash: string; url: string }>();
const profiles: { pubkey: string; created_at: number; content: string; tags: string[][] }[] = [];

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: SELF } }) }));
vi.mock("@/hooks/useDm17", () => ({ useDm17Conversations: () => ({ conversations: [] }) }));
vi.mock("@/hooks/useMediaPolicy", () => ({ useMediaPolicy: () => ({}) }));
const store = Promise.resolve({ query: async () => profiles });
vi.mock("@/hooks/useEventStore", () => ({ useEventStore: () => store }));
vi.mock("@/concord/lib/iconThumbs", () => ({ readIconThumb: (id: string) => thumbs.get(id) }));
vi.mock("@/lib/shareTargets", () => ({
  sentRooms: () => ledger,
  subscribeSentRooms: () => () => {},
  warmSentRooms: () => Promise.resolve(),
}));
vi.mock("@/lib/shareTarget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/shareTarget")>()),
  hasShareTarget: () => true,
  maxShareShortcuts: async () => 8,
  ShareTarget: { publishShortcuts: (opts: { shortcuts: ShareShortcutItem[] }) => publishShortcuts(opts) },
}));

const { useShareShortcuts } = await import("@/hooks/useShareShortcuts");

async function published(): Promise<ShareShortcutItem[]> {
  renderHook(() => useShareShortcuts());
  await vi.advanceTimersByTimeAsync(6000);
  expect(publishShortcuts).toHaveBeenCalled();
  return publishShortcuts.mock.calls.at(-1)![0].shortcuts;
}

describe("useShareShortcuts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    publishShortcuts.mockClear();
    ledger.length = 0;
    thumbs.clear();
    profiles.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hands a Concord channel its community's decrypted thumbnail", async () => {
    thumbs.set("comm", { hash: "h", url: "data:image/png;base64,AAAA" });
    ledger.push({ route: "/c/comm/chan", entry: { sentAt: 10, label: "#armada · Soapbox", space: "Soapbox" } });

    expect(await published()).toEqual([
      { id: "/c/comm/chan", label: "#armada · Soapbox", monogram: "SO", iconUrl: "data:image/png;base64,AAAA" },
    ]);
  });

  it("labels a Concord channel channel-first and monograms it by its community", async () => {
    ledger.push({ route: "/c/comm/chan", entry: { sentAt: 10, label: "#a-very-long-channel-name · Soapbox", space: "Soapbox" } });

    expect(await published()).toEqual([
      { id: "/c/comm/chan", label: "#a-very-long-channel-name · Soapbox", monogram: "SO" },
    ]);
  });

  it("gives every target a monogram, so one with no picture isn't blank", async () => {
    profiles.push({ pubkey: PEER, created_at: 1, content: JSON.stringify({ name: "alice" }), tags: [] });
    ledger.push(
      { route: "/c/other/chan", entry: { sentAt: 30, label: "#general" } },
      { route: `/dm/${PEER}`, entry: { sentAt: 20 } },
      { route: `/dm/${NAMELESS}`, entry: { sentAt: 10 } },
    );

    const shortcuts = await published();
    expect(shortcuts.map((s) => [s.label.slice(0, 5), s.monogram, s.iconUrl])).toEqual([
      ["#gene", "#", undefined],
      ["alice", "A", undefined],
      ["npub1", "?", undefined],
    ]);
  });
});
