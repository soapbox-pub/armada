import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatMsg } from "@/components/chat/transport";

const config: { absoluteTimestamps?: boolean } = {};
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config }) }));
vi.mock("@/hooks/useAppConfigField", () => ({ useAppConfigField: (key: keyof typeof config) => config[key] }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsTouch: () => false, useIsMobile: () => false }));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useMuteList", () => ({
  useMutedPubkeys: () => ({ mutedPubkeys: new Set<string>(), ready: true }),
  useMuteToggle: () => ({ muted: false, canMute: false, pending: false, label: "Mute", toggle: async () => {} }),
}));
vi.mock("@/hooks/useMutedPubkeys", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: new Set() }) }));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey?: string) => (pubkey ?? "").slice(0, 8),
  useScopedIdentity: (pubkey?: string) => ({ displayName: (pubkey ?? "").slice(0, 8) }),
}));
vi.mock("@/hooks/useMentionNameMap", () => ({ useMentionNameMap: () => ({ byName: new Map(), regex: null }) }));
vi.mock("@/hooks/useMentionLabels", () => ({ useMentionLabels: () => () => "@Alice" }));
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [], isLoading: false }) }));
vi.mock("@/hooks/useResolvedMediaSrc", () => ({ useResolvedMediaSrc: () => ({ src: undefined }) }));
vi.mock("@/hooks/useSearchProfiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useSearchProfiles")>()),
  useSearchProfiles: () => ({ data: [] }),
}));
vi.mock("@/components/chat/ProfilePreviewCard", () => ({
  ProfilePreviewCard: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name }: { name?: string }) => <span>{name ?? "Alice"}</span>,
}));
vi.mock("@/components/BotPill", () => ({ BotPill: () => null }));

import { ThreadMessage } from "@/components/chat/ThreadPanel";
import { fullDateTime } from "@/lib/formatTime";

const event = {
  id: "f".repeat(64),
  pubkey: "a".repeat(64),
  created_at: Date.UTC(2024, 2, 5, 15, 7) / 1000,
  kind: 9,
  content: "hello",
  tags: [],
} as unknown as ChatMsg;

function renderMessage(): string {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThreadMessage event={event} canReact={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return container.textContent ?? "";
}

afterEach(() => {
  cleanup();
  delete config.absoluteTimestamps;
});

describe("ThreadMessage time", () => {
  it("shows the date with the time when message times are on, since a thread has no day dividers", () => {
    config.absoluteTimestamps = true;
    expect(renderMessage()).toContain(fullDateTime(event.created_at));
  });

  it("shows only the clock time when message times are off", () => {
    expect(renderMessage()).not.toContain("2024");
  });
});
