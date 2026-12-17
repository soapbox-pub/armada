// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";
import type { OpenedChat } from "@/concord/lib/chat";

const h = vi.hoisted(() => ({
  /** The store as each read sees it, by channel. */
  stored: new Map<string, OpenedChat[]>(),
  /** Full scans (every channel) wait here until released. */
  heldScans: [] as Array<() => void>,
  ring: undefined as ((scopes: string[]) => void) | undefined,
}));

vi.mock("@/concord/lib/rumorStore", () => ({
  queryRumorsByChannel: vi.fn(async (_community: string, channelIds: string[]) => {
    // A snapshot taken when the read starts, as an IndexedDB transaction is.
    const snapshot = new Map(channelIds.flatMap((id) => (h.stored.has(id) ? [[id, h.stored.get(id)!] as const] : [])));
    if (channelIds.length > 1) await new Promise<void>((resolve) => h.heldScans.push(resolve));
    return snapshot;
  }),
}));

vi.mock("@/wire/useWireScopes", () => ({
  useWireScopes: (onScopes: (scopes: string[]) => void) => {
    h.ring = onScopes;
  },
}));

const { useCommunityRumors } = await import("./useCommunityRumors");

const CHANNELS = ["chan-1", "chan-2"];

const row = (rumorId: string, channelIdHex: string): OpenedChat => ({
  rumorId, author: "peer", kind: 9, content: rumorId, tags: [], ms: 1000, createdAt: 1, channelIdHex, epoch: 0n,
});

describe("useCommunityRumors before its first scan lands", () => {
  it("keeps a message stored while the first scan was reading", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useCommunityRumors("community", CHANNELS), { wrapper });

    // The first scan has started (and taken its snapshot) but not finished.
    await vi.waitFor(() => expect(h.heldScans).toHaveLength(1));

    // A message for chan-2 is stored and rung; its delta read finds it at once.
    h.stored.set("chan-2", [row("fresh", "chan-2")]);
    act(() => h.ring!(["c2:chan-2"]));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // The first scan lands with its older snapshot, which lacks the message.
    await act(async () => { h.heldScans.shift()!(); });

    await vi.waitFor(() => {
      expect(result.current.byChannel.get("chan-2")?.map((r) => r.rumorId)).toEqual(["fresh"]);
    });
  });
});
