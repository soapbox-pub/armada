/**
 * An arrival fact re-scans only its own channel: the rail mounts one unread hook per
 * community, and a fact landing for every slow sender's message must not re-scan
 * every channel of every community.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { createElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";

import type { OpenedChat } from "@/concord/lib/chat";
import { noteConcordArrivals, readConcordArrivals } from "@/concord/lib/concordArrivals";

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();

const ME = "a".repeat(64);
const h = vi.hoisted(() => ({
  scans: [] as string[],
  byCommunity: new Map<string, Map<string, OpenedChat[]>>(),
}));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useMuteList", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: NONE }) }));
vi.mock("@/concord/hooks/useCommunityRumors", () => ({
  useCommunityRumors: (id: string) => ({ byChannel: h.byCommunity.get(id)!, isLoading: false }),
}));
const NONE = new Set<string>();
vi.mock("@/concord/hooks/useChannel", () => ({
  channelFirstSeenQuery: (c: string | undefined, ch: string) => ({ queryKey: ["first-seen", c, ch], queryFn: () => new Map() }),
  establishedSince: () => undefined,
  useChatModeration: () => ({ banned: NONE, canDelete: () => false, canMentionEveryone: undefined, holdsPost: undefined }),
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({ useCommunityEntry: () => undefined }));
vi.mock("@/concord/lib/quarantineMemory", () => ({
  quarantineMemoryRevision: () => 0,
  recallQuarantined: (_c: string, channel: string) => {
    h.scans.push(channel);
    return undefined;
  },
  rememberQuarantined: () => undefined,
  subscribeQuarantineMemory: () => () => undefined,
}));
const READ = {};
vi.mock("@/hooks/useReadState", () => ({
  concordReadKey: (idHex: string) => `c2:${idHex}`,
  useReadStateSelect: (select: (map: Record<string, number>) => unknown) => select(READ),
  useReadStateActions: () => ({ getLastRead: () => 0, markRead: () => undefined }),
}));

const { useConcordUnread } = await import("@/concord/hooks/useConcordUnread");

const COMMUNITIES = 4;
const CHANNELS = 5;

it("re-scans only the channel that gained an arrival fact", async () => {
  const ids: string[] = [];
  for (let c = 0; c < COMMUNITIES; c++) {
    const id = c.toString(16).padStart(64, "0");
    ids.push(id);
    const byChannel = new Map<string, OpenedChat[]>();
    for (let ch = 0; ch < CHANNELS; ch++) {
      const channel = `${c}${ch}`.padStart(64, "f");
      const rows = Array.from({ length: 20 }, (_, i) => ({
        rumorId: `${channel}-${i}`,
        author: "b".repeat(64),
        kind: 9,
        createdAt: 1_700_000_000 + i,
        ms: (1_700_000_000 + i) * 1000,
        content: "hi",
        tags: [],
        channelIdHex: channel,
      }) as unknown as OpenedChat);
      byChannel.set(channel, rows);
    }
    h.byCommunity.set(id, byChannel);
  }
  function Row({ id }: { id: string }) {
    useConcordUnread({ idHex: id } as never, [...h.byCommunity.get(id)!.keys()].map((idHex) => ({ idHex }) as never));
    return null;
  }
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  render(createElement("div", null, ids.map((id) => createElement(Row, { key: id, id }))), { wrapper });
  await act(() => readConcordArrivals(ME).then(() => undefined));
  await act(async () => {});

  h.scans = [];
  const target = [...h.byCommunity.get(ids[0])!.values()][0].at(-1)!;
  await act(() => noteConcordArrivals(ME, [target], target.createdAt + 600));
  expect(new Set(h.scans)).toEqual(new Set([target.channelIdHex]));
});
