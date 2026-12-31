/**
 * The foreground notifier on the desktop shell, which presents through the page's
 * `Notification` constructor: what a reaction's body says, and that a room's later
 * notification is tagged apart from the one it replaces so its click still lands.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatRoute } from "@/lib/routes";
import type { NotifyCandidate } from "@/wire/notify";

import { useForegroundNotifications } from "./useForegroundNotifications";

const h = vi.hoisted(() => ({
  sink: undefined as ((c: NotifyCandidate[]) => void) | undefined,
}));

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: { automaticSettingsSync: false, pushPrefs: { dmRequests: "full", reactions: true } } }),
}));
vi.mock("@/lib/notificationSettingsAuthority", () => ({
  useNotificationSettingsReady: () => true,
  notificationPolicyIsAuthoritative: () => true,
}));
vi.mock("@/hooks/useEventStore", () => ({ useEventStore: () => undefined }));
vi.mock("@/hooks/useReadState", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useReadState")>()),
  useReadState: () => ({ readState: {} }),
}));
vi.mock("@/hooks/useNotifLevels", () => ({
  useNotifLevels: () => ({ channelLevel: () => "all", concordChannelLevel: () => "all", dmLevel: () => "all" }),
}));
vi.mock("@/hooks/useKnownDmPeers", () => ({ useKnownDmPeers: () => ({ isKnown: () => true, knownConversationKeys: [] }) }));
vi.mock("@/hooks/useUserGroupList", () => ({ useUserGroupList: () => ({ data: undefined }) }));
vi.mock("@/hooks/useMuteList", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: new Set() }) }));
vi.mock("@/hooks/useMediaPolicy", () => ({ useMediaPolicy: () => ({}) }));
vi.mock("@/hooks/useBlossomServers", () => ({ useBlossomServers: () => [] }));
vi.mock("@/wire/useWireNip29Groups", () => ({ useWireNip29Groups: () => [] }));
vi.mock("@/concord/hooks/useCommunityList", () => ({ useCommunityList: () => ({ data: undefined }) }));
vi.mock("@/hooks/useForegroundNotificationSettings", () => ({ isForegroundNotifyReady: () => true }));
vi.mock("@/lib/nip17/dm17Store", () => ({ queryDm17Conversations: async () => [] }));
vi.mock("@/lib/notificationSounds", () => ({
  loadNotificationSoundSettings: () => ({ enabled: false }),
  playNotificationSound: () => {},
}));
vi.mock("@/lib/desktop", async (orig) => ({
  ...(await orig<typeof import("@/lib/desktop")>()),
  isDesktop: () => true,
  desktop: () => ({ isDesktop: true }),
  showDesktopWindow: () => {},
  requestDesktopAttention: () => {},
}));
vi.mock("@/lib/notificationRoom", () => ({
  nip29RoomIdentity: async () => ({ title: "General" }),
  concordRoomIdentity: async () => ({ title: "General" }),
}));
vi.mock("@/wire/notify", async (orig) => ({
  ...(await orig<typeof import("@/wire/notify")>()),
  registerNotifySink: (next: (c: NotifyCandidate[]) => void) => {
    h.sink = next;
    return () => {
      h.sink = undefined;
    };
  },
}));

class FakeNotification {
  static permission = "granted";
  static shown: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public title: string, public options: NotificationOptions) {
    FakeNotification.shown.push(this);
  }
  get body() {
    return this.options.body;
  }
  get tag() {
    return this.options.tag;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
}

const location = { current: "" };
function LocationProbe() {
  location.current = useLocation().pathname;
  return null;
}

function wrapper({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter>
      <LocationProbe />
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    </MemoryRouter>
  );
}

const NOW = 1_800_000_000_000;
let seq = 0;

function inRoom(overrides: Partial<NotifyCandidate>): NotifyCandidate {
  seq += 1;
  return {
    plane: "nip29",
    author: "b".repeat(64),
    createdAt: NOW / 1000 + seq,
    mention: false,
    kind: 9,
    content: "hi",
    roomKey: "",
    readKey: "",
    path: `/s/relay.test/g/m/${seq.toString(16).padStart(64, "0")}`,
    relayUrl: "wss://relay.test",
    groupId: "g",
    eventId: seq.toString(16).padStart(64, "0"),
    ...overrides,
  };
}

/** A reaction as ingest builds it: the emoji in `reactionEmoji`, no `content`. */
function reaction(emoji: string): NotifyCandidate {
  const { content: _content, ...rest } = inRoom({ kind: 7, mention: true, reaction: true, reactionEmoji: emoji });
  return rest;
}

describe("useForegroundNotifications on the desktop shell", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    FakeNotification.shown = [];
    vi.stubGlobal("Notification", FakeNotification);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const deliver = async (cand: NotifyCandidate) => {
    act(() => h.sink!([cand]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
  };

  it("names the emoji the reaction carried, not the default thumbs up", async () => {
    renderHook(() => useForegroundNotifications(), { wrapper });
    await deliver(reaction("😂"));
    expect(FakeNotification.shown).toHaveLength(1);
    expect(FakeNotification.shown[0].body).toContain("😂");
    expect(FakeNotification.shown[0].body).not.toContain("👍");
  });

  it("tags a room's next notification apart, closes the one it replaces, and its click opens the message", async () => {
    renderHook(() => useForegroundNotifications(), { wrapper });
    await deliver(inRoom({}));
    const target = reaction("😂");
    await deliver(target);
    const [first, second] = FakeNotification.shown;
    expect(second).toBeDefined();
    expect(second.tag).not.toBe(first.tag);
    expect(first.closed).toBe(true);
    expect(second.closed).toBe(false);

    act(() => second.onclick?.());
    expect(location.current).toBe(target.path);
  });

  it("shows a Concord reaction's emoji, and View opens the channel at the message reacted to", async () => {
    const community = "c".repeat(64);
    const channel = "d".repeat(64);
    const reacted = "ab".repeat(32);
    renderHook(() => useForegroundNotifications(), { wrapper });
    // As ingest builds it (`concordCandidates`): the emoji apart from `content`, the path at the target.
    await deliver({
      plane: "c2",
      author: "b".repeat(64),
      createdAt: NOW / 1000 + 1,
      mention: true,
      reaction: true,
      reactionEmoji: "😂",
      kind: 7,
      roomKey: `c2:${channel}`,
      readKey: channel,
      path: chatRoute({ kind: "concord", communityId: community, channelId: channel, messageId: reacted }),
      eventId: "e".repeat(64),
      channelIdHex: channel,
    });
    const [shown] = FakeNotification.shown;
    expect(shown.body).toContain("😂");
    expect(shown.body).not.toContain("👍");

    act(() => shown.onclick?.());
    expect(location.current).toBe(`/c/${community}/${channel}/m/${reacted}`);
  });
});
