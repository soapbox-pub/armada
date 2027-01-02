import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NostrRumor } from "@/lib/nostrRumor";
import type { ReactNode } from "react";

/**
 * Verifies the viewport gating on the /dm conversation list against the REAL
 * ConversationList — rendering the component the page renders, not a stand-in.
 *
 * The report this exists for was that a 32-conversation inbox still mounted
 * every row. The whole hook stack around the list is stubbed so the assertion
 * is about which rows MOUNT and nothing else.
 */

const spies = vi.hoisted(() => ({
  useAuthor: vi.fn(),
  follows: [] as { pubkey: string; metadata: { name: string }; event: { tags: string[][] } }[],
  mutedWord: null as ((message: { pubkey: string; content: string }) => boolean) | null,
  showDmPreviews: false,
  unreadBehind: new Set<string>(),
}));

vi.mock("@/components/DmInboxNotice", () => ({ DmInboxNotice: () => null }));
vi.mock("@/components/DmStuckDecryptNotice", () => ({ DmStuckDecryptNotice: () => null }));
vi.mock("@/hooks/useAuthor", () => ({
  useAuthor: (pubkey?: string) => {
    spies.useAuthor(pubkey);
    return { data: undefined };
  },
}));
vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { pubkey: "f".repeat(64) } }),
}));
vi.mock("@/hooks/useReadState", () => ({
  useReadState: () => ({ getLastRead: () => 0, markRead: () => {} }),
  useReadStateActions: () => ({ getLastRead: () => 0, markRead: () => {} }),
  useReadStampsSig: () => "",
  dmReadKey: (peer: string) => `dm:${peer}`,
}));
vi.mock("@/hooks/useCall", () => ({
  useCall: () => ({ registerCallBarSlot: () => () => {}, activeCall: undefined }),
}));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({
    config: {
      showDmRequests: true,
      showDmPreviews: spies.showDmPreviews,
      mutedWords: [],
      appRelays: [],
      dmRelays: [],
    },
  }),
}));
vi.mock("@/hooks/useMuteList", () => ({
  useMuteUser: () => ({ mutateAsync: async () => {} }),
  useMuteToggle: () => ({ muted: false, canMute: false, pending: false, label: "Mute", toggle: async () => {} }),
}));
vi.mock("@/hooks/useMutedWords", () => ({ useMutedWordFilter: () => spies.mutedWord }));
vi.mock("@/hooks/useUnreadBehindMuted", () => ({
  useUnreadBehindMuted: () => (conversation: string) => spies.unreadBehind.has(conversation),
}));
vi.mock("@/hooks/useToast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/hooks/useOpenProfile", () => ({ useOpenProfile: () => () => {} }));
vi.mock("@/hooks/useSharedCommunities", () => ({ useSharedCommunities: () => new Map() }));
vi.mock("@/hooks/useSearchProfiles", () => ({
  useSearchProfiles: () => ({ data: [], isFetching: false, followedPubkeys: new Set() }),
  useFollowSearch: (query: string, enabled: boolean) =>
    enabled && query.trim()
      ? spies.follows.filter((p) => p.metadata.name.includes(query.trim().toLowerCase()))
      : [],
}));
vi.mock("@/hooks/useDmMessageSearch", () => ({ useDmMessageSearch: () => new Map() }));
vi.mock("@/hooks/useNip05Resolve", () => ({ useVerifiedNip05: () => undefined }));
// Composes the row's title from every participant's profile, which means a
// query client and the profile sync topic. The names are not what this file
// asserts on, so it takes the same stub treatment as the rest of the stack.
vi.mock("@/hooks/useDmConversationName", () => ({
  useDmConversationName: (peers: string[]) => ({
    name: peers.join(", "),
    names: peers,
    metadata: undefined,
  }),
}));
vi.mock("@/hooks/usePinnedDms", () => ({
  usePinnedDms: () => ({ pinned: [], isPinned: () => false, togglePin: () => {} }),
}));
vi.mock("@/hooks/useRailDms", () => ({
  useRailDms: () => ({ isOnRail: () => false, toggleRail: () => {} }),
}));
vi.mock("@/hooks/useDm17", () => ({
  useDm17Backfill: () => ({ hasMore: false, isLoading: false, loadOlder: async () => [] }),
  useDm17Conversations: () => ({ rows: [], isLoading: false }),
  useDm17HistoryIncomplete: () => false,
  useDm17Support: () => true,
}));
vi.mock("@/components/auth/AccountBar", () => ({ AccountBar: () => null }));
vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name }: { name?: string }) => <span>{name}</span>,
}));
vi.mock("@/components/BotPill", () => ({ BotPill: () => null }));

import { TooltipProvider } from "@/components/ui/tooltip";
import { dmRowMutedWord } from "@/hooks/useMutedRequests";
import { ConversationList, dmListRowLatestMarker } from "@/pages/DMsPage";

type DmListRow = Parameters<typeof ConversationList>[0]["rows"][number];

// Controllable IntersectionObserver: nothing intersects until a test says so.
const observers: MockIO[] = [];
class MockIO {
  els = new Set<Element>();
  root = null;
  rootMargin = "";
  thresholds: number[] = [];
  constructor(private cb: IntersectionObserverCallback) {
    observers.push(this);
  }
  observe(el: Element) {
    this.els.add(el);
  }
  unobserve(el: Element) {
    this.els.delete(el);
  }
  disconnect() {
    this.els.clear();
  }
  takeRecords() {
    return [];
  }
  fire() {
    const entries = [...this.els].map(
      (target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry,
    );
    this.cb(entries, this as unknown as IntersectionObserver);
  }
}

function fireAll() {
  act(() => {
    for (const io of [...observers]) io.fire();
  });
}

function conversations(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const peer = getPublicKey(generateSecretKey());
    return {
      conversation: peer,
      peers: [peer],
      latest: {
        id: `${i}`,
        pubkey: peer,
        created_at: 1_700_000_000 - i,
        kind: 4,
        content: "",
        tags: [],
      } as NostrRumor,
      plaintext: `message ${i}`,
      mine: false,
    };
  });
}

/** Mounted conversation rows (each ConversationRow renders one button). */
function rowCount(container: HTMLElement): number {
  return container.querySelectorAll("button[data-conversation]").length;
}

/** Unmounted rows still showing their spacer. */
function placeholderCount(container: HTMLElement): number {
  return [...container.querySelectorAll("div[aria-hidden]")].filter(
    (el) => (el as HTMLElement).style.height === "64px",
  ).length;
}

function list(rows: DmListRow[], extra?: Record<string, unknown>): ReactNode {
  return (
    <TooltipProvider>
    <ConversationList
      rows={rows}
      requestRows={[]}
      view="inbox"
      onViewChange={() => {}}
      previews={{}}
      events={[]}
      activePeer={undefined}
      dmSupported
      isLoading={false}
      hasUnread={false}
      onMarkAllRead={() => {}}
      onCompose={() => {}}
      openPeer={() => {}}
      startDm={() => {}}
      closePeer={() => {}}
      loadMore={async () => 0}
      hasMore={false}
      isLoadingMore={false}
      {...extra}
    />
    </TooltipProvider>
  );
}

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal("IntersectionObserver", MockIO);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  spies.follows = [];
  spies.mutedWord = null;
  spies.showDmPreviews = false;
  spies.unreadBehind.clear();
});

describe("ConversationList viewport gating", () => {
  it("gates rows past the first screenful on a 32-conversation inbox", () => {
    const { container } = render(list(conversations(32)));

    // EAGER_ROWS = 12 render immediately; the remaining 20 are placeholders,
    // each holding open the row's height so the scrollbar doesn't lie.
    expect(rowCount(container)).toBe(12);
    expect(placeholderCount(container)).toBe(20);
    expect(observers.length).toBe(20);
    // Only the mounted rows stood up per-row queries.
    expect(spies.useAuthor).toHaveBeenCalledTimes(12);

    // Scrolling them into view mounts them; no row is lost.
    fireAll();
    expect(rowCount(container)).toBe(32);
    expect(placeholderCount(container)).toBe(0);
  });

  it("mounts every row when the list is shorter than the eager window", () => {
    const { container } = render(list(conversations(8)));

    expect(rowCount(container)).toBe(8);
    expect(observers.length).toBe(0);
  });

  it("gates the request tier by position too", () => {
    const requestRows = conversations(30);
    const { container } = render(
      list([], { requestRows, view: "requests" }),
    );

    expect(rowCount(container)).toBe(12);
    expect(placeholderCount(container)).toBe(18);
  });

  it("lists filtered strangers only once asked, below the requests", () => {
    const [request, ...filtered] = conversations(3);
    const view = render(list([], { requestRows: [request], filteredRows: filtered, view: "requests" }));

    expect(rowCount(view.container)).toBe(1);
    const toggle = view.getByRole("button", { name: /Filtered/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(rowCount(view.container)).toBe(3);
    fireEvent.click(toggle);
    expect(rowCount(view.container)).toBe(1);
  });

  it("keeps the requests reachable when every one of them is filtered", () => {
    const filtered = conversations(2);
    const inbox = render(list([], { requestRows: [], filteredRows: filtered }));
    expect(inbox.getByText("2 filtered conversations")).toBeInTheDocument();
    inbox.unmount();

    const requests = render(list([], { requestRows: [], filteredRows: filtered, view: "requests", dismissRequests: () => {} }));
    expect(requests.getByText("No message requests.")).toBeInTheDocument();
    expect(requests.getByRole("button", { name: "Dismiss all requests" })).toBeInTheDocument();
  });

  it("renders an index-only row without fabricating a preview or unread marker", () => {
    const peer = getPublicKey(generateSecretKey());
    const indexed = [{
      conversation: peer,
      peers: [peer],
      indexedLatest: { createdAt: 1_700_000_000, id: "a".repeat(64) },
      mine: true,
    }];
    const view = render(list(indexed));

    expect(view.queryByLabelText("Unread messages")).toBeNull();
    expect(view.queryByText("Encrypted message")).toBeNull();
    expect(rowCount(view.container)).toBe(1);
  });

  it("paints a synchronized index row while message history is still loading", () => {
    const peer = getPublicKey(generateSecretKey());
    const indexed: DmListRow[] = [{
      conversation: peer,
      peers: [peer],
      indexedLatest: { createdAt: 1_700_000_000, id: "a".repeat(64) },
      mine: true,
    }];
    const view = render(list(indexed, { isLoading: true }));

    expect(rowCount(view.container)).toBe(1);
  });

  it("keeps an unsynchronized partial history behind the cold-start skeleton", () => {
    const partial = conversations(1);
    const view = render(list(partial, { isLoading: true }));

    expect(rowCount(view.container)).toBe(0);
  });
});

describe("ConversationList search", () => {
  it("offers followed people who have no conversation yet", () => {
    const [existing] = conversations(1);
    const fresh = getPublicKey(generateSecretKey());
    spies.follows = [
      { pubkey: existing.peers[0], metadata: { name: "hzrd-old" }, event: { tags: [] } },
      { pubkey: fresh, metadata: { name: "hzrd149" }, event: { tags: [] } },
    ];
    const startDm = vi.fn();
    const view = render(list([existing], { startDm }));

    fireEvent.click(view.getByRole("button", { name: "Search conversations" }));
    fireEvent.change(view.getByRole("textbox", { name: "Search conversations" }), {
      target: { value: "hzrd" },
    });

    expect(view.getByText("People you follow")).toBeTruthy();
    expect(view.queryByText("hzrd-old")).toBeNull();
    fireEvent.click(view.getByText("hzrd149"));
    expect(startDm).toHaveBeenCalledWith(fresh);
  });
});

describe("muted words in the DM list", () => {
  const scam = (message: { pubkey: string; content: string }) => message.content.includes("is.gd");

  it("drops the preview and unread mark of a row whose latest trips them", () => {
    spies.mutedWord = scam;
    spies.showDmPreviews = true;
    const [muted, clean] = conversations(2);
    muted.plaintext = "claim your prize at https://is.gd/x";
    const view = render(list([muted, clean]));

    expect(view.queryByText(/is\.gd/)).toBeNull();
    expect(view.getByText("message 1")).toBeInTheDocument();
    expect(view.getAllByLabelText("Unread messages")).toHaveLength(1);
  });

  it("keeps the unread mark, without the preview, when an unread message came before it", () => {
    spies.mutedWord = scam;
    spies.showDmPreviews = true;
    const [muted] = conversations(1);
    muted.plaintext = "claim your prize at https://is.gd/x";
    spies.unreadBehind.add(muted.conversation);
    const view = render(list([muted]));

    expect(view.queryByText(/is\.gd/)).toBeNull();
    expect(view.getAllByLabelText("Unread messages")).toHaveLength(1);
  });

  it("judges a kind-4 row by its decrypted preview, and nothing undecrypted", () => {
    const [row] = conversations(1);
    const kind4 = { ...row, plaintext: undefined };
    expect(dmRowMutedWord(kind4, { [row.conversation]: "see is.gd/x" }, scam)).toBe(true);
    expect(dmRowMutedWord(kind4, {}, scam)).toBe(false);
    expect(dmRowMutedWord(kind4, { [row.conversation]: "see is.gd/x" }, null)).toBe(false);
  });
});

describe("DM list latest marker", () => {
  const actual = {
    id: "a".repeat(64),
    pubkey: "b".repeat(64),
    created_at: 100,
    kind: 14,
    content: "message",
    tags: [],
  } as NostrRumor;

  it("uses a newer synchronized index marker when local history is partial", () => {
    expect(dmListRowLatestMarker({
      latest: actual,
      indexedLatest: { createdAt: 101, id: "c".repeat(64) },
    })).toEqual({ created_at: 101, id: "c".repeat(64) });
  });

  it("keeps the actual event authoritative when timestamps tie", () => {
    expect(dmListRowLatestMarker({
      latest: actual,
      indexedLatest: { createdAt: 100, id: "c".repeat(64) },
    })).toBe(actual);
  });
});
