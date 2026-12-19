import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatMsg } from "@/components/chat/transport";
import { AppProvider } from "@/components/AppProvider";
import type { AppConfig } from "@/contexts/AppContext";
import { useAppContext } from "@/hooks/useAppContext";

/**
 * A write to an AppConfig field no message row reads (here `memberListVisible`, as
 * toggling the member list does) must not re-render the loaded `ChatMessage`s, which
 * once each subscribed to the whole AppContext; one they do read still reaches them.
 * Under the real AppProvider.
 *
 * Renders are counted at a hook every row calls once per render
 * (`useIsUserBanned`); a `<Profiler>` misses context-only re-renders.
 */

const reads = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/lib/blocklistStore", async (orig) => {
  const actual = await orig<typeof import("@/lib/blocklistStore")>();
  return { ...actual, useIsUserBanned: () => { reads.n++; return actual.useIsUserBanned(); } };
});
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useMuteList", () => ({
  useMutedPubkeys: () => ({ mutedPubkeys: new Set<string>(), ready: true }),
  useMuteToggle: () => ({ muted: false, canMute: false, pending: false, label: "Mute", toggle: async () => {} }),
}));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey?: string) => (pubkey ?? "").slice(0, 8),
  useScopedIdentity: (pubkey?: string) => ({ displayName: (pubkey ?? "").slice(0, 8) }),
}));
vi.mock("@/hooks/useMentionNameMap", () => ({ useMentionNameMap: () => ({ byName: new Map(), regex: null }) }));
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [], isLoading: false }) }));
vi.mock("@/hooks/useResolvedMediaSrc", () => ({ useResolvedMediaSrc: (ref: unknown) => ({ src: typeof ref === "string" ? ref : undefined }) }));
vi.mock("@/components/chat/ProfilePreviewCard", () => ({ ProfilePreviewCard: ({ children }: { children?: ReactNode }) => <>{children}</> }));
vi.mock("@/components/DisplayName", () => ({ DisplayName: ({ name }: { name?: string }) => <span>{name}</span> }));

import { ChatMessage } from "@/components/chat/ChatMessage";

const AUTHORS = Array.from({ length: 24 }, (_, i) => i.toString(16).padStart(64, "0"));
const BODIES = [
  "hello everyone, this is a perfectly ordinary chat message with a bit of length",
  "**bold** text, some _italics_, an `inline code` span, and a #hashtag in the mix",
  "a longer note.\n\nwith two blocks and\n- a\n- little\n- bullet list at the end",
];
const ROWS = 200;
const messages: ChatMsg[] = Array.from({ length: ROWS }, (_, i) => ({
  id: i.toString(16).padStart(64, "0"),
  pubkey: AUTHORS[i % AUTHORS.length],
  created_at: 1_700_000_000 + i,
  kind: 9,
  content: `${BODIES[i % BODIES.length]} row ${i}`,
  tags: [],
}) as ChatMsg);

let updateConfig: (fn: (c: AppConfig) => AppConfig) => void = () => {};
function Grab() {
  const { updateConfig: update } = useAppContext();
  useEffect(() => { updateConfig = update; }, [update]);
  return null;
}

afterEach(cleanup);

describe("ChatMessage rows under AppConfig writes", () => {
  it("[perf] re-render for the fields they read, not for every config write", () => {
    // Rows are rendered once into a stable element so only the config can reach them.
    const rows = messages.map((m) => <ChatMessage key={m.id} event={m} canWrite canModerate={false} />);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AppProvider storageKey="perf:app-config">
            <Grab />
            {rows}
          </AppProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const perRow = reads.n / ROWS;
    const WRITES = 10;
    reads.n = 0;
    const times: number[] = [];
    for (let i = 0; i < WRITES; i++) {
      const t = performance.now();
      act(() => updateConfig((c) => ({ ...c, memberListVisible: i % 2 === 0 })));
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const unrelated = Math.round(reads.n / perRow);

    reads.n = 0;
    act(() => updateConfig((c) => ({ ...c, messageHoverActions: !c.messageHoverActions })));
    const related = Math.round(reads.n / perRow);
    console.log(`[perf] ${WRITES} memberListVisible writes × ${ROWS} rows: ${unrelated} row renders, median ${times[WRITES >> 1].toFixed(1)}ms per write; a messageHoverActions write: ${related} row renders`);
    expect(unrelated).toBe(0);
    expect(related).toBe(ROWS);
  }, 60_000);
});
