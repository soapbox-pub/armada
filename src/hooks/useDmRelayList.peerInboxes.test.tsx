/**
 * `usePeerInboxes` across lookups: a round a relay didn't answer must not replace an inbox
 * found before, and a send doesn't route on such a round without asking again.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NostrEvent } from "@nostrify/nostrify";
import type { ReactNode } from "react";

const PEER = "p".repeat(64);
const OURS = "wss://ours.test";
const INBOX = "wss://their-inbox.test";

const h = vi.hoisted(() => ({
  /** What each discovery read answers: their list, or silence from every relay. */
  answers: [] as Array<"list" | "silent">,
  reads: 0,
}));

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "s".repeat(64) } }) }));
vi.mock("@/hooks/useKnownDmPeers", () => ({ useKnownDmPeers: () => ({ isKnown: () => false }) }));
vi.mock("@/contexts/AppContext", () => ({
  accountDataRelays: () => [OURS],
  effectiveDmRelays: () => [OURS],
  selfStateRelays: () => [OURS],
}));
vi.mock("@/lib/indexerLookup", () => ({ queryIndexers: async () => ({ events: [], answered: ["wss://indexer.test"] }) }));
vi.mock("@/lib/nip65", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/nip65")>();
  return {
    ...actual,
    queryExplicitRelaysWithStatus: async (_nostr: unknown, urls: string[]) => {
      const answer = h.answers[Math.min(h.reads, h.answers.length - 1)];
      h.reads += 1;
      if (answer === "silent") return { events: [], answered: [], failed: urls };
      const list = {
        id: "l".repeat(64), pubkey: PEER, kind: 10050, created_at: 1, tags: [["relay", INBOX]], content: "", sig: "",
      } as NostrEvent;
      return { events: [list], answered: urls, failed: [] };
    },
  };
});

import { usePeerInboxes } from "@/hooks/useDmRelayList";

function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => usePeerInboxes([PEER]), { wrapper });
}

beforeEach(() => {
  h.answers = [];
  h.reads = 0;
});

describe("usePeerInboxes", () => {
  it("keeps an inbox found before when a later lookup gets no answer", async () => {
    h.answers = ["list", "silent"];
    const { result } = render();
    await waitFor(() => expect(result.current.byPeer.get(PEER)?.relays).toEqual([INBOX]));

    let found: ReadonlyMap<string, { relays: string[] }> | undefined;
    await act(async () => {
      found = await result.current.resolve({ fresh: true });
    });
    expect(h.reads).toBe(2);
    expect(found?.get(PEER)?.relays).toEqual([INBOX]);
    expect(result.current.byPeer.get(PEER)?.relays).toEqual([INBOX]);
  });

  it("asks again before a send rather than routing on an older lookup that got no answer", async () => {
    h.answers = ["silent", "list"];
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { result } = render();
      await waitFor(() => expect(result.current.byPeer.get(PEER)).toMatchObject({ relays: [], confirmed: false }));
      vi.setSystemTime(Date.now() + 10_000);

      let found: ReadonlyMap<string, { relays: string[] }> | undefined;
      await act(async () => {
        found = await result.current.resolve({ forSend: true });
      });
      expect(found?.get(PEER)?.relays).toEqual([INBOX]);
    } finally {
      vi.useRealTimers();
    }
  });
});
