/**
 * What the rail's badge costs while nothing changes: it is mounted once per community.
 * A suspect channel's first-seen read is not polled from here (each poll re-scanned the
 * community), and the staff signature isn't rebuilt by a render with the same batch.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OpenedChat } from "@/concord/lib/chat";

const SUSPECT = "1".repeat(64);
const CLEAN = "2".repeat(64);
const h = vi.hoisted(() => ({
  firstSeenReads: 0,
  scans: [] as string[],
  staffCalls: 0,
  byChannel: new Map<string, OpenedChat[]>(),
}));
const NONE = new Set<string>();

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useMuteList", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: NONE }) }));
vi.mock("@/concord/hooks/useCommunityRumors", () => ({
  useCommunityRumors: () => ({ byChannel: h.byChannel, isLoading: false }),
}));
const isStaff = (author: string) => {
  h.staffCalls++;
  return author.startsWith("0");
};
vi.mock("@/concord/hooks/useChannel", () => ({
  // The real options' shape (a 5-minute interval for the timeline), the read counted.
  channelFirstSeenQuery: (c: string, ch: string) => ({
    queryKey: ["concord-channel-first-seen", c, ch],
    queryFn: async () => {
      h.firstSeenReads++;
      return new Map<string, number>();
    },
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
  }),
  establishedSince: () => undefined,
  useChatModeration: () => ({ banned: NONE, canDelete: () => false, canMentionEveryone: undefined, holdsPost: undefined, isStaff }),
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({ useCommunityEntry: () => undefined }));
// The window-only fold flags something in SUSPECT only.
vi.mock("@/concord/lib/floodCluster", () => ({
  quarantinedIn: (rumors: OpenedChat[]) => new Set(rumors[0]?.channelIdHex === SUSPECT ? [rumors[0].rumorId] : []),
}));
vi.mock("@/concord/lib/quarantineMemory", () => ({
  quarantineMemoryRevision: () => 0,
  recallQuarantined: (_c: string, channel: string) => void h.scans.push(channel),
  rememberQuarantined: () => undefined,
  subscribeQuarantineMemory: () => () => undefined,
}));
vi.mock("@/concord/lib/concordArrivals", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/concordArrivals")>()),
  readConcordArrivals: async () => new Map(),
}));
vi.mock("@/hooks/useReadState", () => ({
  concordReadKey: (idHex: string) => `c2:${idHex}`,
  useReadStateSelect: (select: (map: Record<string, number>) => unknown) => select({}),
  useReadStateActions: () => ({ getLastRead: () => 0, markRead: () => undefined }),
}));

const { useConcordUnread } = await import("@/concord/hooks/useConcordUnread");

const rows = (channel: string): OpenedChat[] =>
  Array.from({ length: 200 }, (_, i) => ({
    rumorId: `${channel}-${i}`,
    author: (i % 50).toString(16).padStart(64, "b"),
    kind: 9,
    createdAt: 1_700_000_000 + i,
    ms: (1_700_000_000 + i) * 1000,
    content: "hi",
    tags: [],
    channelIdHex: channel,
  }) as unknown as OpenedChat);

beforeEach(() => {
  vi.useFakeTimers();
  h.byChannel = new Map([[SUSPECT, rows(SUSPECT)], [CLEAN, rows(CLEAN)]]);
  h.firstSeenReads = 0;
  h.scans = [];
  h.staffCalls = 0;
});
afterEach(() => vi.useRealTimers());

function mount() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  const channels = [{ idHex: SUSPECT }, { idHex: CLEAN }] as never;
  return renderHook(() => useConcordUnread({ idHex: "c".repeat(64) } as never, channels), { wrapper });
}

it("reads a suspect channel's first-seen once, and leaves the clean channel alone while idle", async () => {
  mount();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  const reads0 = h.firstSeenReads;
  const cleanScans0 = h.scans.filter((c) => c === CLEAN).length;
  await act(() => vi.advanceTimersByTimeAsync(30 * 60_000));
  expect(reads0).toBe(1);
  expect(h.firstSeenReads - reads0).toBe(0);
  expect(h.scans.filter((c) => c === CLEAN).length - cleanScans0).toBe(0);
});

it("doesn't re-judge staff over the batch on a render that changed neither", async () => {
  const view = mount();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  const before = h.staffCalls;
  for (let i = 0; i < 10; i++) view.rerender();
  expect(h.staffCalls - before).toBe(0);
});
