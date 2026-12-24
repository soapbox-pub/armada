import { cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";
import type { ChatMsg } from "@/components/chat/transport";
import type { ReplyGestures } from "@/contexts/AppContext";

/** `doubleTapToEdit`: a double-tap (touch) or double-click (desktop) on your own message edits it. */

const ME = "a".repeat(64);
const touch = vi.hoisted(() => ({ value: true }));

vi.mock("@/hooks/useIsMobile", () => ({
  useIsTouch: () => touch.value,
  useIsMobile: () => touch.value,
}));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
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
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppContext, defaultConfig } from "@/contexts/AppContext";

function message(pubkey: string): ChatMsg {
  return { id: pubkey.slice(0, 1).repeat(64), pubkey, created_at: 1_700_000_000, kind: 9, content: "hello there", tags: [] } as ChatMsg;
}

function renderRow(event: ChatMsg, opts: { doubleTapToEdit: boolean; replyGestures?: ReplyGestures }) {
  const onReply = vi.fn();
  const onEdit = vi.fn();
  const config = { ...defaultConfig, doubleTapToEdit: opts.doubleTapToEdit, replyGestures: opts.replyGestures ?? "doubleTap" };
  const view = render(
    <AppContext.Provider value={{ config, updateConfig: () => {} }}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TooltipProvider>
            <ChatMessage event={event} canWrite canModerate={false} onReply={onReply} onEdit={onEdit} />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </AppContext.Provider>,
  );
  const body = view.getByText("hello there");
  return { onReply, onEdit, body };
}

/** jsdom has no PointerEvent, so its fields are set on the event by hand. */
function touchPointer(target: Element, type: "pointerDown" | "pointerUp") {
  const event = createEvent[type](target);
  for (const [key, value] of Object.entries({ pointerType: "touch", clientX: 10, clientY: 10 })) {
    Object.defineProperty(event, key, { value });
  }
  fireEvent(target, event);
}

function doubleTap(target: Element) {
  for (let i = 0; i < 2; i++) {
    touchPointer(target, "pointerDown");
    touchPointer(target, "pointerUp");
  }
}

afterEach(() => {
  cleanup();
  touch.value = true;
});

describe("ChatMessage double-tap to edit", () => {
  it("replies to your own message on double-tap while the setting is off", () => {
    const { onReply, onEdit, body } = renderRow(message(ME), { doubleTapToEdit: false });
    doubleTap(body);
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("edits your own message on double-tap while the setting is on", () => {
    const { onReply, onEdit, body } = renderRow(message(ME), { doubleTapToEdit: true });
    doubleTap(body);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onReply).not.toHaveBeenCalled();
  });

  it("still replies to someone else's message on double-tap", () => {
    const { onReply, onEdit, body } = renderRow(message("b".repeat(64)), { doubleTapToEdit: true });
    doubleTap(body);
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("edits on double-tap even when reply gestures are swipe only", () => {
    const { onEdit, body } = renderRow(message(ME), { doubleTapToEdit: true, replyGestures: "swipe" });
    doubleTap(body);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("edits your own message on double-click on desktop, and only then", () => {
    touch.value = false;
    const own = renderRow(message(ME), { doubleTapToEdit: true });
    fireEvent.doubleClick(own.body);
    expect(own.onEdit).toHaveBeenCalledTimes(1);
    cleanup();

    const off = renderRow(message(ME), { doubleTapToEdit: false });
    fireEvent.doubleClick(off.body);
    expect(off.onEdit).not.toHaveBeenCalled();
    cleanup();

    const other = renderRow(message("b".repeat(64)), { doubleTapToEdit: true });
    fireEvent.doubleClick(other.body);
    expect(other.onEdit).not.toHaveBeenCalled();
    expect(other.onReply).not.toHaveBeenCalled();
  });
});
