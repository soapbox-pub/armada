import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * An edit can change a message's attachments while leaving its text alone (coloured
 * text names them only in `imeta`), so the row must draw the edited set, not the
 * parse it kept for the message's id.
 */

vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useApps", () => ({ useApps: () => ({ activeApp: null, launchApp: () => {} }) }));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey?: string) => (pubkey ?? "").slice(0, 8),
  useScopedIdentity: (pubkey?: string) => ({ displayName: (pubkey ?? "").slice(0, 8) }),
}));
vi.mock("@/hooks/useMentionNameMap", () => ({ useMentionNameMap: () => ({ byName: new Map(), regex: null }) }));
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [], isLoading: false }) }));

import { ChatContent } from "@/components/chat/ChatContent";

const ID = "e".repeat(64);
const IMAGE = "https://blossom.example.com/" + "c".repeat(64) + ".jpg";

afterEach(cleanup);

function Wrap({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

const message = (tags: string[][]) => ({ id: ID, pubkey: "d".repeat(64), created_at: 1700000000, kind: 9, tags, content: "look at this" });

describe("a message whose edit changed only its attachments", () => {
  it("shows an image the edit added", () => {
    const { container, rerender } = render(<ChatContent event={message([])} />, { wrapper: Wrap });
    expect(container.querySelector("img")).toBeNull();
    rerender(<ChatContent event={message([["imeta", `url ${IMAGE}`, "m image/jpeg"], ["edited", "1700000100"]])} />);
    expect(container.querySelector(`img[src="${IMAGE}"]`)).not.toBeNull();
  });

  it("stops showing an image the edit removed", () => {
    const { container, rerender } = render(<ChatContent event={message([["imeta", `url ${IMAGE}`, "m image/jpeg"]])} />, { wrapper: Wrap });
    expect(container.querySelector(`img[src="${IMAGE}"]`)).not.toBeNull();
    rerender(<ChatContent event={message([["imeta"], ["edited", "1700000100"]])} />);
    expect(container.querySelector(`img[src="${IMAGE}"]`)).toBeNull();
  });
});
