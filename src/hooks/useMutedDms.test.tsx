/** The muted-word reads behind the DM surfaces: which requests are filtered, and what is unread behind a muted head. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

import { useMutedRequests } from "@/hooks/useMutedRequests";
import { useUnreadBehindMuted } from "@/hooks/useUnreadBehindMuted";
import { dmThreadScope, emitWireScopes } from "@/wire/bus";

const A = "1".repeat(64);
const B = "2".repeat(64);
const h = vi.hoisted(() => ({
  mutedWord: null as ((message: { pubkey: string; content: string }) => boolean) | null,
  history: new Set<string>(),
  unread: new Map<string, number>(),
  lastRead: 0,
}));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useMutedWords", () => ({ useMutedWordFilter: () => h.mutedWord }));
vi.mock("@/hooks/useReadState", async (orig) => {
  const getLastRead = () => h.lastRead;
  return {
    ...(await orig<typeof import("@/hooks/useReadState")>()),
    useReadStateActions: () => ({ getLastRead }),
    useReadStampsSig: () => String(h.lastRead),
  };
});
vi.mock("@/lib/nip17/dm17Store", () => ({
  dm17IncomingAnyMuted: async (_self: string, peers: string[]) => h.history.has(peers[0]),
  countUnreadDm17Messages: async (_self: string, peers: string[]) => {
    const count = h.unread.get(peers[0]);
    if (count === undefined) throw new Error("read failed");
    return count;
  },
}));

function makeWrapper() {
  const client = new QueryClient();
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const row = (peer: string, id: string, plaintext: string | undefined, kind = 14) => ({
  conversation: peer,
  peers: [peer],
  latest: { id, pubkey: peer, kind, content: plaintext ?? "" },
  plaintext,
});
const head = (peer: string, rumorId: string, content: string) => ({
  key: peer,
  peers: [peer],
  latest: { rumorId, author: peer, createdAt: 100, content },
});

beforeEach(() => {
  h.mutedWord = (message) => message.content.includes("is.gd");
  h.history.clear();
  h.unread.clear();
  h.lastRead = 0;
});

describe("useMutedRequests", () => {
  const render = (rows: ReturnType<typeof row>[]) =>
    renderHook((props: { rows: ReturnType<typeof row>[] }) => useMutedRequests(props.rows, {}), {
      initialProps: { rows },
      wrapper: makeWrapper(),
    });

  it("has a muted newest message at once, and a muted older one once read, kind-4 heads included", async () => {
    h.history.add(B);
    const { result } = render([row(A, "1", "is.gd/x"), row(B, "2", undefined, 4)]);
    expect([...result.current]).toEqual([A]);
    await waitFor(() => expect([...result.current].sort()).toEqual([A, B]));
  });

  it("holds a request while its new clean message is read for", async () => {
    h.history.add(A);
    const { result, rerender } = render([row(A, "1", "is.gd/x")]);
    await act(async () => {});
    const seen: boolean[] = [];
    rerender({ rows: [row(A, "2", "hello?")] });
    seen.push(result.current.has(A));
    await act(async () => {});
    seen.push(result.current.has(A));
    expect(seen).toEqual([true, true]);
  });

  it("looks again when older history lands under the same newest message", async () => {
    const { result } = render([row(A, "1", "hello?")]);
    await act(async () => {});
    expect(result.current.has(A)).toBe(false);
    h.history.add(A);
    act(() => emitWireScopes([dmThreadScope(A)]));
    await waitFor(() => expect(result.current.has(A)).toBe(true), { timeout: 3_000 });
  });

  it("is empty with no words set", () => {
    h.mutedWord = null;
    expect(render([row(A, "1", "is.gd/x")]).result.current.size).toBe(0);
  });
});

describe("useUnreadBehindMuted", () => {
  const render = (heads: ReturnType<typeof head>[]) =>
    renderHook((props: { heads: ReturnType<typeof head>[] }) => useUnreadBehindMuted(props.heads, h.mutedWord), {
      initialProps: { heads },
      wrapper: makeWrapper(),
    });

  it("finds the conversations with an unread message before the muted one", async () => {
    h.unread.set(A, 1).set(B, 0);
    const { result } = render([head(A, "1", "is.gd/x"), head(B, "2", "is.gd/y")]);
    await waitFor(() => expect(result.current(A)).toBe(true));
    expect(result.current(B)).toBe(false);
  });

  it("counts a failed read as unread rather than lose a message", async () => {
    const { result } = render([head(A, "1", "is.gd/x")]);
    await waitFor(() => expect(result.current(A)).toBe(true));
  });

  it("drops the mark as soon as the conversation is read", async () => {
    h.unread.set(A, 1);
    const heads = [head(A, "1", "is.gd/x")];
    const { result, rerender } = render(heads);
    await waitFor(() => expect(result.current(A)).toBe(true));
    h.lastRead = 100;
    rerender({ heads });
    expect(result.current(A)).toBe(false);
  });
});
