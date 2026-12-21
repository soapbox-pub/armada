import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [] }) }));
vi.mock("@/hooks/useMentionLabels", () => ({ useMentionLabels: () => () => "@Alice" }));
vi.mock("@/hooks/useMutedPubkeys", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: new Set() }) }));
vi.mock("@/hooks/useSearchProfiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useSearchProfiles")>()),
  useSearchProfiles: () => ({ data: [] }),
}));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name }: { name?: string }) => <span>{name ?? "Alice"}</span>,
}));
vi.mock("@/components/BotPill", () => ({ BotPill: () => null }));

import { MessageEditBox } from "@/components/chat/MessageEditBox";
import { MentionRosterContext } from "@/components/chat/mentionRoster";
import { emojiTags } from "@/concord/lib/emojiSet";
import type { AppScope } from "@/contexts/AppsContext";
import { ChatScopeContext } from "@/contexts/ChatScopeContext";

const alice = "a".repeat(64);
const aliceRef = `nostr:${nip19.npubEncode(alice)}`;

function setup(roster: string[] | undefined, opts: { content?: string; tags?: string[][]; scope?: AppScope } = {}) {
  const client = new QueryClient();
  client.setQueryData(["author", alice], { metadata: { name: "Alice" } });
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ChatScopeContext.Provider value={opts.scope}>
        <MentionRosterContext.Provider value={roster}>{children}</MentionRosterContext.Provider>
      </ChatScopeContext.Provider>
    </QueryClientProvider>
  );
  render(<MessageEditBox content={opts.content ?? "hi"} tags={opts.tags ?? []} sendOnEnter onSubmit={onSubmit} onCancel={onCancel} />, { wrapper });
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  const type = (value: string) => act(() => {
    fireEvent.change(field, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
    fireEvent.input(field);
  });
  return { field, type, onSubmit, onCancel };
}

const menu = () => document.querySelector("[data-autocomplete-dropdown]");

afterEach(cleanup);

describe("MessageEditBox mentions", () => {
  it("suggests the room's members and inserts the picked one instead of saving", () => {
    const { field, type, onSubmit } = setup([alice]);
    type("hi @al");
    expect(menu()?.textContent).toContain("Alice");

    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(menu()).toBeNull();

    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(`hi ${aliceRef} `, []);
  });

  it("closes the menu on Escape without cancelling the edit", () => {
    const { field, type, onCancel } = setup([alice]);
    type("hi @al");
    expect(menu()).not.toBeNull();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
  });

  it("opens the menu below a box with no room above it", () => {
    const { field, type } = setup([alice]);
    field.getBoundingClientRect = () => ({ top: 40, bottom: 80, left: 0, right: 300, width: 300, height: 40, x: 0, y: 40, toJSON: () => ({}) });
    type("hi @al");
    const style = (menu() as HTMLElement).style;
    expect(style.top).toBe("86px");
    expect(style.bottom).toBe("");
  });

  it("offers nothing where the room's composer has mentions off", () => {
    const { type } = setup(undefined);
    type("hi @al");
    expect(menu()).toBeNull();
  });
});

describe("MessageEditBox emoji", () => {
  const party = emojiTags({
    shortcode: "party",
    image: { url: `https://blossom.example/${"1".padStart(64, "0")}`, key: "a".repeat(64), nonce: "b".repeat(32), hash: "1".padStart(64, "c") },
    m: "image/png",
  });
  const concord = { kind: "concord", community: {}, channel: {} } as AppScope;

  it("saves the text's emoji with the keys the message carried, inside a Community", () => {
    const { field, onSubmit } = setup(undefined, { content: "hi :party:", tags: party, scope: concord });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("hi :party:", party);
  });

  it("never carries a community emoji's keys anywhere else", () => {
    const { field, onSubmit } = setup(undefined, { content: "hi :party:", tags: party });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("hi :party:", []);
  });
});

describe("MessageEditBox resize", () => {
  // jsdom has no PointerEvent; a MouseEvent carries the button and coordinates.
  globalThis.PointerEvent ??= class extends MouseEvent {} as unknown as typeof PointerEvent;

  it("takes the height its bottom edge is dragged to, past the automatic ceiling, and double-click resets it", () => {
    const { field } = setup(undefined);
    const handle = document.querySelector<HTMLElement>('[data-resize-handle="bottom"]')!;
    handle.setPointerCapture = vi.fn();
    handle.hasPointerCapture = () => true;
    handle.releasePointerCapture = vi.fn();
    expect(field.style.height).toBe("0px");

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 340 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 340 });
    expect(field.style.height).toBe("240px");
    expect(field.style.maxHeight).toBe("none");

    // Moves after the drag ended change nothing.
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 500 });
    expect(field.style.height).toBe("240px");

    fireEvent.doubleClick(handle);
    expect(field.style.height).toBe("0px");
    expect(field.style.maxHeight).toBe("");
  });
});
