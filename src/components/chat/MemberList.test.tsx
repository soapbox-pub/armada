import { act, cleanup, render } from "@testing-library/react";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

/** Where MemberList files each member: one row per member, whichever sections claim them. */

const spies = vi.hoisted(() => ({
  useAuthor: vi.fn(),
  useUserStatus: vi.fn(),
  useScopedIdentity: vi.fn(),
  useMemberSearch: vi.fn(),
}));

vi.mock("@/hooks/useAuthor", () => ({
  useAuthor: (pubkey?: string) => {
    spies.useAuthor(pubkey);
    return { data: undefined };
  },
}));
// The mute menu item's mutations reach for the relay pool; this tree has none.
// `useMutedPubkeys` would be safe (it reads a context with a no-mutes default),
// but the module is mocked whole so the two can't disagree about the shape.
vi.mock("@/hooks/useMuteList", () => ({
  useMutedPubkeys: () => ({ mutedPubkeys: new Set<string>(), ready: true }),
  useMuteToggle: () => ({
    muted: false,
    canMute: false,
    pending: false,
    label: "Mute",
    toggle: async () => {},
  }),
}));
// Each row's `useUserModeration` asks who the viewer is; logged out offers no actions.
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useUserStatus", () => ({
  useUserStatus: (pubkey?: string, type = "general") => {
    spies.useUserStatus(pubkey, type);
    return { data: undefined };
  },
  isStatusExpired: () => false,
}));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedIdentity: (pubkey: string) => {
    spies.useScopedIdentity(pubkey);
    return { displayName: pubkey.slice(0, 8) };
  },
}));
vi.mock("@/hooks/useMemberSearch", () => ({
  useMemberSearch: (roster: string[], query: string) => {
    spies.useMemberSearch(roster, query);
    return null; // no search active
  },
  useMemberNameOrder: () => (a: string, b: string) => a.localeCompare(b),
}));
// Each row's card, by pubkey, so a test can open and close it.
const cards = vi.hoisted(() => new Map<string, (open: boolean) => void>());
vi.mock("@/components/chat/ProfilePreviewCard", () => ({
  ProfilePreviewCard: ({ pubkey, onOpenChange, children }: { pubkey: string; onOpenChange?: (open: boolean) => void; children?: ReactNode }) => {
    if (onOpenChange) cards.set(pubkey, onOpenChange);
    return <>{children}</>;
  },
}));
vi.mock("@/components/dialogs/StatusDialog", () => ({ StatusDialog: () => null }));
vi.mock("@/components/BotPill", () => ({ BotPill: () => null }));
vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name }: { name?: string }) => <span>{name}</span>,
}));
vi.mock("@/components/chat/CustomEmoji", () => ({
  EmojifiedText: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

import { MemberList } from "@/components/chat/MemberList";

// Controllable IntersectionObserver: it never fires on its own (offscreen), and
// a test can `fireAll()` to simulate every observed row scrolling into view.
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

function pubkeys(n: number): string[] {
  return Array.from({ length: n }, () => getPublicKey(generateSecretKey()));
}

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal("IntersectionObserver", MockIO);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  cards.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("MemberList sections", () => {
  it("lists a member awaiting approval once, under the hoisted Role that holds them", () => {
    const [held, waiting, regular] = pubkeys(3);
    const { container } = render(
      <MemberList
        admins={[]}
        members={[held, waiting, regular]}
        roleSections={[{ id: "artists", name: "Artists", color: 0, members: [held] }]}
        awaiting={[held, waiting]}
      />,
    );
    fireAll();
    expect(container.querySelectorAll(".gutter-tick").length).toBe(3);
  });
});

describe("MemberList invite action", () => {
  it("offers Invite people under the header only when given a handler, phones only", () => {
    const onInvite = vi.fn();
    const { getByRole, rerender, queryByRole } = render(
      <MemberList admins={[]} members={pubkeys(2)} onInvite={onInvite} />,
    );
    const button = getByRole("button", { name: "Invite people" });
    // Desktop shows the list beside the page and keeps inviting in its menus.
    expect(button.className).toContain("sidebar:hidden");
    act(() => button.click());
    expect(onInvite).toHaveBeenCalledTimes(1);

    rerender(<MemberList admins={[]} members={pubkeys(2)} />);
    expect(queryByRole("button", { name: "Invite people" })).toBeNull();
  });
});

describe("MemberList while a member's card is open", () => {
  /** Section headings and member names in document order. */
  const order = (container: HTMLElement) =>
    [...container.querySelectorAll("h3, .gutter-tick")].map((el) => el.textContent?.trim().split(" ")[0] ?? "");

  it("keeps the member where the card opened, so granting a hoisted Role doesn't close it", () => {
    const [bob] = pubkeys(1);
    const name = bob.slice(0, 8);
    const list = (sectioned: string[]) => (
      <MemberList admins={[]} members={[bob]} roleSections={[{ id: "mods", name: "Mods", color: 0, members: sectioned }]} />
    );
    const { container, getByText, rerender } = render(list([]));
    fireAll();
    const row = getByText(name);
    expect(order(container)).toEqual(["Members", "Mods", "Everyone", name]);

    act(() => cards.get(bob)!(true));
    rerender(list([bob]));
    // Same node: the row (and the card hanging off it) wasn't remounted.
    expect(getByText(name)).toBe(row);
    // Mods holds only them, so it waits for the card to close rather than showing empty.
    expect(order(container)).toEqual(["Members", "Everyone", name]);

    act(() => cards.get(bob)!(false));
    fireAll();
    expect(order(container)).toEqual(["Members", "Mods", name, "Everyone"]);
  });
});
