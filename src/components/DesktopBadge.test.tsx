import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DesktopBadge } from "./DesktopBadge";

const state = vi.hoisted(() => ({
  communities: [] as { community_id: string }[],
  servers: [] as string[],
  groups: [] as { id: string; relay: string }[],
  concordUnread: {} as Record<string, Record<string, { latest: number; mention: boolean }>>,
  relayUnreadCalls: [] as string[],
  badge: vi.fn<(n: number) => void>(),
}));

vi.mock("@/lib/desktop", () => ({
  isDesktop: () => true,
  setDesktopBadge: (n: number) => state.badge(n),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "me" } }) }));
vi.mock("@/hooks/useUserGroupList", () => ({ useUserGroupList: () => ({ data: { groups: state.groups } }) }));
vi.mock("@/hooks/useNip29Servers", () => ({ useNip29Servers: () => state.servers }));
vi.mock("@/hooks/useMutes", () => ({
  useMutes: () => ({ isConcordChannelMuted: () => false, isChannelMuted: () => false }),
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({
  useLiveCommunities: () => state.communities,
  useCommunity: (id: string) => ({ id }),
}));
vi.mock("@/concord/hooks/useControlPlane", () => ({ useChannels: () => [] }));
vi.mock("@/concord/hooks/useConcordUnread", () => ({
  useConcordUnread: (community: { id: string }) => ({ byChannel: state.concordUnread[community.id] ?? {} }),
}));
vi.mock("@/hooks/useRelayUnread", () => ({
  useRelayUnread: (relay: string) => {
    state.relayUnreadCalls.push(relay);
    return { byGroup: {} };
  },
}));

const lastBadge = () => state.badge.mock.calls.at(-1)?.[0];

describe("DesktopBadge", () => {
  beforeEach(() => {
    state.communities = [];
    state.servers = [];
    state.groups = [];
    state.concordUnread = {};
    state.relayUnreadCalls = [];
    state.badge.mockClear();
  });

  it("drops a community's unread from the badge once it leaves the list", () => {
    state.communities = [{ community_id: "a" }, { community_id: "b" }];
    state.concordUnread = { a: { ch1: { latest: 1, mention: false } } };
    const view = render(<DesktopBadge />);
    expect(lastBadge()).toBe(1);

    state.communities = [{ community_id: "b" }];
    view.rerender(<DesktopBadge />);
    expect(lastBadge()).toBe(0);
  });

  it("counts a server's groups under the normalized relay URL the rail shows", () => {
    state.servers = ["wss://relay.example.com/"];
    state.groups = [
      { id: "g1", relay: "wss://Relay.Example.com" },
      { id: "g2", relay: "wss://elsewhere.example.com/" },
    ];
    render(<DesktopBadge />);
    expect(new Set(state.relayUnreadCalls)).toEqual(new Set(["wss://relay.example.com/"]));
  });
});
