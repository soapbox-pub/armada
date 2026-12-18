import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CustomEmoji } from "@/hooks/useCustomEmojis";

const owner = "a".repeat(64);
const own: CustomEmoji[] = [
  { shortcode: "party", url: "https://example.com/my-party.png" },
  { shortcode: "wave", url: "https://example.com/wave.png" },
];
const community: CustomEmoji = {
  shortcode: "party",
  url: "https://blossom.example/party",
  sealed: { shortcode: "party", pointer: { url: "https://blossom.example/party", key: "a".repeat(64), nonce: "b".repeat(32), hash: "c".repeat(64) }, m: "image/png" },
};

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: owner } }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useEventStore", () => ({ useEventStore: () => new Promise(() => {}) }));
vi.mock("@/buzz/useBuzzEmojiPalette", () => ({ useBuzzEmojiPalette: () => [] }));
// The open Community's Emoji Set, wherever a chat scope names one.
vi.mock("@/concord/hooks/useCommunityEmojiPalette", () => ({ useCommunityEmojiPalette: (c: unknown) => (c ? [community] : []) }));
vi.mock("@/hooks/useUserStatus", () => ({
  useUserStatus: () => ({ data: undefined }),
  useSetUserStatus: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/components/chat/EmojiShortcodeAutocomplete", () => ({ EmojiShortcodeAutocomplete: () => null }));
vi.mock("@/components/chat/EmojiPicker", () => ({
  EmojiPicker: ({ customEmojis }: { customEmojis: CustomEmoji[] }) => (
    <ul aria-label="offered">
      {customEmojis.map((e) => (
        <li key={e.url}>{e.url}</li>
      ))}
    </ul>
  ),
}));

import { StatusDialog } from "@/components/dialogs/StatusDialog";
import type { AppScope } from "@/contexts/AppsContext";
import { ChatScopeContext } from "@/contexts/ChatScopeContext";
import { CustomEmojisProvider } from "@/hooks/useCustomEmojis";

afterEach(cleanup);

describe("StatusDialog emoji", () => {
  it("offers the user's own emoji in a Community too, never the Community's", async () => {
    const client = new QueryClient();
    client.setQueryData(["custom-emojis", owner], own);
    const concord = { kind: "concord", community: {}, channel: {} } as AppScope;
    // Opened from a Community's member list: the chat surface's palette leads with the Community's.
    render(
      <QueryClientProvider client={client}>
        <ChatScopeContext.Provider value={concord}>
          <CustomEmojisProvider>
            <StatusDialog open onOpenChange={() => {}} />
          </CustomEmojisProvider>
        </ChatScopeContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add emoji" }));
    const offered = await screen.findByRole("list", { name: "offered" });
    expect([...offered.querySelectorAll("li")].map((li) => li.textContent)).toEqual(own.map((e) => e.url));
  });
});
