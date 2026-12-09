import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatMsg } from "@/components/chat/transport";

// A portaled menu stands in for the message's own context menu.
vi.mock("@/components/chat/ChatMessage", () => ({
  ChatMessage: ({ event }: { event: ChatMsg }) => (
    <>
      <span>{event.content}</span>
      {createPortal(<button type="button">menu item</button>, document.body)}
    </>
  ),
}));

import { DmSearchResult } from "@/components/DmSearchResult";

const msg = { id: "a".repeat(64), pubkey: "b".repeat(64), content: "hello there", created_at: 1, kind: 14, tags: [] } as unknown as ChatMsg;

function renderRow(onJumpTo = vi.fn()) {
  render(
    <DmSearchResult
      event={msg}
      highlight="hello"
      canWrite
      canModerate={false}
      sendStatus={undefined}
      nameBadge={undefined}
      onJumpTo={onJumpTo}
    />,
  );
  return onJumpTo;
}

describe("DmSearchResult", () => {
  afterEach(cleanup);

  it("jumps to its message when clicked or tapped", () => {
    const onJumpTo = renderRow();
    fireEvent.click(screen.getByText("hello there"));
    expect(onJumpTo).toHaveBeenCalledWith(msg.id);
  });

  it("jumps from the keyboard", () => {
    const onJumpTo = renderRow();
    const row = screen.getByRole("button", { name: "Jump to this message" });
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.keyDown(row, { key: " " });
    expect(onJumpTo).toHaveBeenCalledTimes(2);
  });

  it("ignores clicks bubbling from the message's portaled menus", () => {
    const onJumpTo = renderRow();
    fireEvent.click(screen.getByText("menu item"));
    expect(onJumpTo).not.toHaveBeenCalled();
  });
});
