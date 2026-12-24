import { NostrLoginProvider } from "@nostrify/react/login";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

import { AppProvider } from "@/components/AppProvider";
import { ReadStateProvider } from "@/components/ReadStateProvider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useReadStateActions } from "@/hooks/useReadState";
import { emitWireScopes, resetWireBus } from "@/wire/bus";

import { GroupChat } from "./GroupChat";

/** What an open NIP-29 channel does for news that isn't its own, and per wire ring. */

const h = vi.hoisted(() => ({ renders: 0, reads: [] as NostrFilter[][], events: [] as NostrEvent[] }));
vi.mock("@/components/chat/MessageTimeline", () => ({ MessageTimeline: () => { h.renders++; return null; } }));
vi.mock("@/components/chat/ChatComposer", () => ({ ChatComposer: () => null }));
vi.mock("@/hooks/useCurrentUser", () => {
  const user = { pubkey: "b".repeat(64), signer: {} };
  return { useCurrentUser: () => ({ user, users: [user] }) };
});
vi.mock("@/hooks/useEventStore", () => {
  const store = Promise.resolve({
    query: async (filters: NostrFilter[]) => {
      h.reads.push(filters);
      return h.events.filter((e) => filters.some((f) => !f.kinds || f.kinds.includes(e.kind)));
    },
    event: async () => {},
    remove: async () => {},
  });
  return { useEventStore: () => store };
});
vi.mock("@nostrify/react", async (original) => {
  const relay = { query: async () => [], req: async function* () {}, event: async () => {} };
  const nostr = { ...relay, relay: () => relay, group: () => relay };
  return { ...(await original<object>()), useNostr: () => ({ nostr }) };
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
let markRead: (key: string, timestamp: number) => void;
function Marker() {
  markRead = useReadStateActions().markRead;
  return null;
}

beforeEach(async () => {
  localStorage.clear();
  h.events = Array.from({ length: 30 }, (_, i) => ({
    id: String(i).padStart(64, "0"), kind: 9, pubkey: "a".repeat(64), created_at: 1_700_000_000 + i, content: "hi", tags: [["h", "g"]], sig: "",
  }));
  render(
    <AppProvider storageKey="test">
      <QueryClientProvider client={new QueryClient()}>
        <NostrLoginProvider storageKey="logins">
          <ReadStateProvider>
            <TooltipProvider>
              <MemoryRouter>
                <Marker />
                <GroupChat relayUrl="wss://test.relay/" groupId="g" canWrite canModerate={false} />
              </MemoryRouter>
            </TooltipProvider>
          </ReadStateProvider>
        </NostrLoginProvider>
      </QueryClientProvider>
    </AppProvider>,
  );
  await waitFor(() => expect(h.renders).toBeGreaterThan(0));
  await settle();
  await settle();
  h.renders = 0;
  h.reads = [];
});
afterEach(() => resetWireBus());

it("does not re-render when another conversation is read", async () => {
  for (let i = 0; i < 5; i++) await act(async () => markRead(`c2:other${i}`, 1_700_000_100));
  await settle();
  expect(h.renders).toBe(0);
});

it("reads the group's deletions once per ring, however many hooks use them", async () => {
  await act(async () => emitWireScopes(["nip29:g"]));
  await settle();
  // One for the timeline's own page, one for the hook the timeline, reactions and threads share.
  expect(h.reads.filter(([f]) => f.kinds?.includes(9005))).toHaveLength(2);
});
