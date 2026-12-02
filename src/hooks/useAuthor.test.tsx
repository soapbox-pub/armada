import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { MutedPubkeysContext } from "@/contexts/MutedPubkeysContext";
import { authorQueryKey, type AuthorResult } from "@/lib/authorCache";

import type { ReactNode } from "react";

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
const store = vi.hoisted(() => ({ query: vi.fn(async (_filters: unknown[]): Promise<unknown[]> => []) }));
vi.mock("@/hooks/useEventStore", () => {
  const ready = Promise.resolve(store);
  return { useEventStore: () => ready };
});
vi.mock("@/sync/profileSync", () => ({ demandProfiles: () => () => {}, hasProfileStamp: async () => false }));

const { useAuthor } = await import("@/hooks/useAuthor");

const PK = "a".repeat(64);
const PROFILE: AuthorResult = {
  metadata: { name: "ana", picture: "https://x.example/p.jpg", banner: "https://x.example/b.jpg" },
  imeta: { picture: { url: "https://x.example/p.jpg" } } as AuthorResult["imeta"],
};

function renderAuthor(muted: string[]) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authorQueryKey(PK), PROFILE);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MutedPubkeysContext.Provider value={{ mutedPubkeys: new Set(muted), ready: true }}>
        {children}
      </MutedPubkeysContext.Provider>
    </QueryClientProvider>
  );
  return renderHook(() => useAuthor(PK), { wrapper });
}

describe("useAuthor", () => {
  it("keeps a blocked user's name but not their picture or banner", async () => {
    const { result } = renderAuthor([PK]);
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.metadata).toEqual({ name: "ana" });
    expect(result.current.data?.imeta).toBeUndefined();
  });

  it("reads the stored profiles of avatars mounting together in one store query", async () => {
    const pks = ["b", "c", "d"].map((c) => c.repeat(64));
    store.query.mockClear();
    store.query.mockImplementation(async () =>
      pks.slice(0, 2).map((pubkey, i) => ({
        id: String(i).repeat(64), pubkey, kind: 0, created_at: 1, tags: [], content: JSON.stringify({ name: `n${i}` }),
      })),
    );
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <MutedPubkeysContext.Provider value={{ mutedPubkeys: new Set(), ready: true }}>{children}</MutedPubkeysContext.Provider>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => pks.map((pk) => useAuthor(pk)), { wrapper });
    await waitFor(() => expect(result.current.every((r) => r.isSuccess)).toBe(true));
    expect(store.query).toHaveBeenCalledTimes(1);
    expect(store.query.mock.calls[0][0]).toEqual([{ kinds: [0], authors: pks }]);
    expect(result.current.map((r) => r.data?.metadata?.name)).toEqual(["n0", "n1", undefined]);
  });

  it("leaves everyone else's profile alone", async () => {
    const { result } = renderAuthor([]);
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual(PROFILE);
  });
});
