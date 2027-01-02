/**
 * A launch badges from the last session's scans until the community's rumors are
 * read (that read waits for the boot gate), and the live scan takes over after.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KIND_MESSAGE } from "@/concord/lib/kinds";
import type { OpenedChat } from "@/concord/lib/chat";
import { _flushUnreadSnapshotForTests, clearUnreadSnapshotMemory } from "@/concord/lib/unreadSnapshot";

const ME = "a".repeat(64);
const X = "b".repeat(64);
const CH = "d".repeat(64);
const QUIET = "e".repeat(64);

const h = vi.hoisted(() => ({
  byChannel: new Map<string, OpenedChat[]>(),
  loaded: false,
  readState: {} as Record<string, number>,
}));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useMuteList", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: new Set<string>() }) }));
vi.mock("@/concord/hooks/useCommunityRumors", () => ({
  useCommunityRumors: () => ({ byChannel: h.byChannel, isLoading: false, loaded: h.loaded }),
}));
vi.mock("@/concord/hooks/useChannel", () => ({
  channelFirstSeenQuery: (c: string | undefined, ch: string) => ({ queryKey: ["first-seen", c, ch], queryFn: () => new Map() }),
  establishedSince: () => undefined,
  useChatModeration: () => ({ banned: new Set<string>(), canDelete: () => false }),
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({ useCommunityEntry: () => undefined }));
vi.mock("@/concord/lib/floodCluster", () => ({ quarantinedIn: () => new Set<string>() }));
vi.mock("@/concord/lib/concordArrivals", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/concordArrivals")>()),
  subscribeConcordArrivals: () => () => undefined,
  readConcordArrivals: async () => new Map(),
}));
vi.mock("@/concord/lib/quarantineMemory", () => ({
  quarantineMemoryRevision: () => 0,
  recallQuarantined: () => undefined,
  rememberQuarantined: () => undefined,
  subscribeQuarantineMemory: () => () => undefined,
}));
vi.mock("@/hooks/useReadState", () => ({
  concordReadKey: (idHex: string) => `c2:${idHex}`,
  useReadStateSelect: (select: (map: Record<string, number>) => unknown) => select(h.readState),
  useReadStateActions: () => ({ getLastRead: (k: string) => h.readState[k] ?? 0, markRead: vi.fn() }),
}));

const { useConcordUnread } = await import("@/concord/hooks/useConcordUnread");

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, children);
}

function row(rumorId: string, createdAt: number, tags: string[][] = []): OpenedChat {
  return { rumorId, author: X, kind: KIND_MESSAGE, createdAt, ms: createdAt * 1000, content: "", tags, channelIdHex: CH } as OpenedChat;
}

const channels = [{ idHex: CH }, { idHex: QUIET }] as never[];
const render = () => renderHook(() => useConcordUnread({ idHex: "cc".repeat(32) } as never, channels), { wrapper });

/** A session that read the store and scanned it, then the app closing. */
async function previousSession(rumors: OpenedChat[]) {
  h.byChannel = new Map([[CH, rumors]]);
  h.loaded = true;
  const { result, unmount } = render();
  await waitFor(() => expect(result.current.byChannel[CH]).toBeDefined());
  unmount();
  _flushUnreadSnapshotForTests();
  clearUnreadSnapshotMemory();
  h.byChannel = new Map();
  h.loaded = false;
}

beforeEach(() => {
  localStorage.clear();
  clearUnreadSnapshotMemory();
  h.byChannel = new Map();
  h.loaded = false;
  h.readState = {};
});

describe("useConcordUnread across launches", () => {
  it("shows the last session's badge and mention before the store is read", async () => {
    await previousSession([row("A", 100), row("B", 200, [["p", ME]])]);
    h.readState[`c2:${CH}`] = 50;
    const { result } = render();
    expect(result.current.byChannel).toEqual({ [CH]: { latest: 200, mention: true } });
  });

  it("applies read state to the remembered scan", async () => {
    await previousSession([row("A", 100), row("B", 200, [["p", ME]])]);
    h.readState[`c2:${CH}`] = 150;
    expect(render().result.current.byChannel).toEqual({ [CH]: { latest: 200, mention: true } });
    h.readState[`c2:${CH}`] = 200;
    expect(render().result.current.byChannel).toEqual({});
  });

  it("lets the store's read replace the remembered scan once it lands", async () => {
    await previousSession([row("B", 200)]);
    h.loaded = true;
    const { result } = render();
    expect(result.current.byChannel).toEqual({});
    _flushUnreadSnapshotForTests();
    clearUnreadSnapshotMemory();
    h.loaded = false;
    expect(render().result.current.byChannel).toEqual({});
  });

  it("is kept per account", async () => {
    await previousSession([row("B", 200)]);
    expect(localStorage.getItem(`armada:concord-unread:${ME}`)).toContain(CH);
    expect(localStorage.getItem(`armada:concord-unread:${X}`)).toBeNull();
  });
});
