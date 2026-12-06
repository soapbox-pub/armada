import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The roster is [bob, ana]; bob is followed, his kind 0 is in the store, and no
// row has put him in the author cache.
vi.mock("@nostrify/react", async (orig) => ({
  ...(await orig<typeof import("@nostrify/react")>()),
  useNostr: () => ({ nostr: { query: async () => [] } }),
}));
vi.mock("@/hooks/useEventStore", () => {
  const bob = "b0".repeat(32);
  const store = {
    query: async (filters: Array<{ kinds?: number[]; authors?: string[] }>) => {
      if (!filters[0]?.kinds?.includes(0) || !filters[0].authors?.includes(bob)) return [];
      await new Promise((resolve) => setTimeout(resolve, 10));
      return [{ id: "d".repeat(64), pubkey: bob, kind: 0, created_at: 1_700_000_000, tags: [], content: JSON.stringify({ name: "bob" }) }];
    },
    event: async () => {},
  };
  const ready = Promise.resolve(store);
  return { useEventStore: () => ready };
});
vi.mock("@/hooks/useFollowList", () => {
  const follows = { data: { event: null, pubkeys: ["b0".repeat(32)] } };
  return { useFollowList: () => follows };
});
vi.mock("@/hooks/useMuteList", () => {
  const muted = { mutedPubkeys: new Set<string>(), ready: true };
  return { useMutedPubkeys: () => muted };
});
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useMediaPolicy", () => {
  const policy = { proxy: "" };
  return {
    useMediaPolicy: () => policy,
    useMediaPolicyConfig: () => ({}),
    useMediaProxyRotation: () => policy,
    useMediaSrc: (url: string | undefined) => url,
  };
});

import { MentionAutocomplete } from "@/components/chat/MentionAutocomplete";

const ROSTER = ["b0".repeat(32), "a1".repeat(32)];

function Field({ content }: { content: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Caret at the end before the autocomplete's effect reads it, as after typing.
  useLayoutEffect(() => ref.current?.setSelectionRange(content.length, content.length), [content]);
  return (
    <>
      <textarea ref={ref} value={content} readOnly />
      <MentionAutocomplete textareaRef={ref} content={content} onInsertMention={() => {}} restrictToPubkeys={ROSTER} />
    </>
  );
}

afterEach(() => cleanup());

describe("MentionAutocomplete", () => {
  it("lists a followed member once the follows' profiles land, with no further keystroke", async () => {
    const queryClient = new QueryClient();
    const tree = (content: string) => (
      <QueryClientProvider client={queryClient}>
        <Field content={content} />
      </QueryClientProvider>
    );
    const { rerender } = render(tree(""));
    rerender(tree("hi @bo"));
    await waitFor(() => expect(screen.getByText("bob")).toBeInTheDocument());
  });
});
