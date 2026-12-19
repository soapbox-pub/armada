import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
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
vi.mock("@/concord/hooks/useCommunityEmojiPalette", () => ({ useCommunityEmojiPalette: (c: unknown) => (c ? [community] : []) }));

import type { AppScope } from "@/contexts/AppsContext";
import { ChatScopeContext } from "@/contexts/ChatScopeContext";
import { CustomEmojisProvider, OwnEmojisProvider, useCustomEmojis } from "@/hooks/useCustomEmojis";

function Offered({ label }: { label: string }) {
  const { emojis } = useCustomEmojis();
  return (
    <ul aria-label={label}>
      {emojis.map((e) => (
        <li key={e.url}>{e.url}</li>
      ))}
    </ul>
  );
}

afterEach(cleanup);

describe("OwnEmojisProvider", () => {
  it("offers a surface that publishes outside the Community only the user's own emoji", () => {
    const client = new QueryClient();
    client.setQueryData(["custom-emojis", owner], own);
    const concord = { kind: "concord", community: {}, channel: {} } as AppScope;
    render(
      <QueryClientProvider client={client}>
        <ChatScopeContext.Provider value={concord}>
          <CustomEmojisProvider>
            <Offered label="chat" />
            <OwnEmojisProvider>
              <Offered label="public" />
            </OwnEmojisProvider>
          </CustomEmojisProvider>
        </ChatScopeContext.Provider>
      </QueryClientProvider>,
    );
    const urls = (label: string) => [...screen.getByRole("list", { name: label }).querySelectorAll("li")].map((li) => li.textContent);
    // The chat around it leads with the Community's, which win their shortcode there...
    expect(urls("chat")).toEqual([community.url, own[1].url]);
    // ...and the public surface gets the user's own, the one the Community's hid included.
    expect(urls("public")).toEqual(own.map((e) => e.url));
  });
});
