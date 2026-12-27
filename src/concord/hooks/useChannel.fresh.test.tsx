import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Channel, Community } from "@/concord/lib/types";
import type { ReactNode } from "react";

const CHANNEL_ID = "aa".repeat(32);

const h = vi.hoisted(() => ({
  hang: false,
  olderSignal: undefined as AbortSignal | undefined,
  fresh: undefined as ((rows: unknown[]) => void) | undefined,
  page: [] as unknown[],
  fold: { roster: { roles: [], grants: [] }, ownerHex: "", banned: new Set<string>(), channels: new Map(), heads: new Map(), signals: new Map() },
}));

// The Guestbook (Timeouts, the writer judge's history) isn't under test here.
vi.mock("@/concord/hooks/useGuestbook", async (orig) => ({
  ...(await orig<typeof import("@/concord/hooks/useGuestbook")>()),
  useGuestbook: () => ({ data: [], timeouts: new Map(), nicknames: new Map(), coalesced: new Map(), history: undefined }),
}));
vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: { relay: () => ({ query: async () => [] }) } }) }));
vi.mock("@/concord/hooks/useControlPlane", () => ({
  useControlFold: () => ({ data: h.fold }),
  useDissolved: () => ({ data: null }),
  citationFor: () => undefined,
}));
vi.mock("@/concord/hooks/usePause", () => ({ useActivePause: () => undefined }));
vi.mock("@/concord/hooks/timelineSnapshot", () => ({
  persistTimelineSnapshot: async () => undefined,
  prewarmTimelineSnapshot: async () => undefined,
  takeSnapshotSeed: () => false,
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "b".repeat(64) } }) }));
vi.mock("@/concord/lib/channelSync", () => ({
  LOAD_OLDER_MAX_PAGES: 3,
  historyRelays: (c: { relays: string[] }) => c.relays,
  backfillStore: (_n: unknown, _r: unknown, _c: unknown, signal: AbortSignal, opts?: { maxPages?: number }) => {
    // Only loadOlder pages with LOAD_OLDER_MAX_PAGES.
    if (!h.hang || opts?.maxPages !== 3) return Promise.resolve({ events: [], exhausted: false });
    h.olderSignal = signal;
    return new Promise(() => {}); // a slow relay page
  },
  setChannelSyncContext: () => () => {},
}));
vi.mock("@/concord/lib/quarantineMemory", () => ({
  quarantineMemoryRevision: () => 0,
  recallQuarantined: () => undefined,
  rememberQuarantined: () => {},
  subscribeQuarantineMemory: () => () => {},
}));
vi.mock("@/sync/syncManager", () => ({ invalidateSyncTopic: () => {} }));
vi.mock("@/sync/useSyncTopic", () => ({ useSyncTopic: () => {} }));
vi.mock("@/wire/useWireScopes", () => ({ useWireScopes: () => {} }));
vi.mock("@/concord/lib/rumorStore", () => ({
  ackPendingWraps: () => {},
  CHAT_ROW_KINDS: [9, 1068, 1111, 1740, 31922, 31923],
  clearStreamExhausted: async () => undefined,
  peekPendingWraps: async () => [],
  queryChannelFirstSeen: async () => new Map(),
  queryChannelFirstSeenCached: async () => new Map(),
  queryChannelPageBefore: async () => ({ events: [], full: false }),
  queryChannelRumors: async () => h.page,
  queryChannelRumorsByIds: async () => [],
  readStreamCursor: async () => undefined,
  onFreshChat: (_id: string, l: (rows: unknown[]) => void) => {
    h.fresh = l;
    return () => undefined;
  },
  pendingChatRows: () => [],
  scheduleExpiredSweep: () => () => undefined,
  updateStreamCursor: async () => undefined,
  writeRumors: () => true,
}));

import { useChannelTimeline, channelKey } from "@/concord/hooks/useChannel";
import type { OpenedChat } from "@/concord/lib/chat";

const community = { idHex: "cc".repeat(32), relays: ["wss://r"] } as unknown as Community;
const channel = {
  idHex: CHANNEL_ID,
  streams: [{ epoch: 0n, group: { pk: "d".repeat(64) } }],
  current: { epoch: 0n, group: { pk: "d".repeat(64) } },
} as unknown as Channel;

const row = (n: number): OpenedChat => ({
  kind: 9,
  rumorId: n.toString(16).padStart(64, "0"),
  author: "e".repeat(64),
  content: `m${n}`,
  tags: [],
  ms: 1_700_000_000_000 + n * 1000,
  createdAt: 1_700_000_000 + n,
  channelIdHex: CHANNEL_ID,
}) as unknown as OpenedChat;

describe("useChannelTimeline fresh rows", () => {
  it("merges what lands in the window and leaves history written below it to the store", async () => {
    // The window: the newest page of a long channel.
    h.page = Array.from({ length: 100 }, (_, i) => row(1000 + i));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useChannelTimeline(community, channel, CHANNEL_ID), { wrapper });
    const cached = () => client.getQueryData<OpenedChat[]>(channelKey(CHANNEL_ID)) ?? [];
    await waitFor(() => expect(cached()).toHaveLength(100));
    await waitFor(() => expect(h.fresh).toBeDefined());

    // The background walk writes older history, and a message arrives live.
    act(() => h.fresh!([...Array.from({ length: 50 }, (_, i) => row(i)), row(2000)]));
    await waitFor(() => expect(cached().some((r) => r.content === "m2000")).toBe(true));
    expect(cached()).toHaveLength(101);
  });
});
