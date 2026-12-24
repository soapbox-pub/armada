import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";
import type { ChatMsg } from "@/components/chat/transport";

/** Reply quotes the part of the message highlighted when it was picked. */

vi.mock("@/hooks/useIsMobile", () => ({
  useIsTouch: () => false,
  useIsMobile: () => false,
}));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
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
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey?: string) => (pubkey ?? "").slice(0, 8),
  useScopedIdentity: (pubkey?: string) => ({ displayName: (pubkey ?? "").slice(0, 8) }),
}));
vi.mock("@/hooks/useMentionNameMap", () => ({
  useMentionNameMap: () => ({ byName: new Map(), regex: null }),
}));
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [], isLoading: false }) }));
vi.mock("@/hooks/useResolvedMediaSrc", () => ({ useResolvedMediaSrc: () => ({ src: undefined }) }));
vi.mock("@/components/chat/ProfilePreviewCard", () => ({
  ProfilePreviewCard: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name }: { name?: string }) => <span>{name}</span>,
}));

import { ChatMessage } from "@/components/chat/ChatMessage";
import { clearReplyExcerpt, usePendingReplyExcerpt } from "@/components/chat/replyExcerptDom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppContext, defaultConfig } from "@/contexts/AppContext";

const event = {
  id: "f".repeat(64),
  pubkey: "a".repeat(64),
  created_at: 1_700_000_000,
  kind: 9,
  content: "hello there, general kenobi",
  tags: [],
} as ChatMsg;

let pending: string | undefined;
function Probe() {
  pending = usePendingReplyExcerpt(event.id);
  return null;
}

function renderRow(onReply = vi.fn()) {
  const view = render(
    <AppContext.Provider value={{ config: defaultConfig, updateConfig: () => {} }}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TooltipProvider>
            <ChatMessage event={event} canWrite canModerate={false} onReply={onReply} />
            <Probe />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </AppContext.Provider>,
  );
  fireEvent.pointerEnter(view.container.querySelector(`[data-event-id="${event.id}"]`)!);
  return { view, onReply };
}

function selectInBody(container: HTMLElement, from: number, to: number) {
  const body = container.querySelector("[data-reply-quotable]")!;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const text = walker.nextNode()!;
  const range = document.createRange();
  range.setStart(text, from);
  range.setEnd(text, to);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  clearReplyExcerpt();
  cleanup();
});

describe("ChatMessage reply excerpt", () => {
  it("quotes the highlighted part of the message", () => {
    const { view, onReply } = renderRow();
    selectInBody(view.container, 13, 27);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(onReply).toHaveBeenCalledWith(event);
    expect(pending).toBe("general kenobi");
  });

  it("keeps the highlight read when the button was pressed, if the click collapsed it", () => {
    const { view } = renderRow();
    selectInBody(view.container, 0, 5);
    const button = screen.getByRole("button", { name: "Reply" });
    fireEvent.pointerDown(button);
    document.getSelection()!.removeAllRanges();
    fireEvent.click(button);
    expect(pending).toBe("hello");
  });

  it("quotes the whole message with nothing highlighted, replacing an earlier pick", () => {
    const { view } = renderRow();
    selectInBody(view.container, 0, 5);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(pending).toBe("hello");
    document.getSelection()!.removeAllRanges();
    const button = screen.getByRole("button", { name: "Reply" });
    fireEvent.pointerDown(button);
    fireEvent.click(button);
    expect(pending).toBeUndefined();
  });
});
