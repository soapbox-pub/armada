/**
 * Where `useDm17Thread.send` puts a message, and what the row hears about it.
 *
 * Every wrap also goes to the sender's own DM relays, so a relay accepting the publish says
 * nothing about the recipient: their app reads only their kind-10050 inbox. A send made
 * while that inbox was still being looked up reached only the sender's relays, and one their
 * inbox relays refused (a punt relay's proof of work) looked sent all the same.
 */

import { NSecSigner } from "@nostrify/nostrify";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PeerInbox } from "@/hooks/useDmRelayList";
import type { OpenedDm } from "@/lib/nip17/protocol";
import type { NostrEvent } from "@nostrify/nostrify";
import type { ReactNode } from "react";

const OWN = "wss://own.test";
const INBOX = "wss://inbox.test";

const h = vi.hoisted(() => {
  const state = {
    self: "",
    peer: "",
    signer: undefined as unknown,
    written: [] as OpenedDm[],
    published: [] as Array<{ url: string; wrap: NostrEvent }>,
    /** A relay's refusal, by URL; absent relays accept. */
    refuse: new Map<string, string>(),
    /** The inbox lookup, swapped per test. */
    lookup: (async () => new Map()) as (opts?: { fresh?: boolean }) => Promise<ReadonlyMap<string, PeerInbox>>,
  };
  // Stable, like the hook's own `resolve`, which reads the current lookup when called.
  const inboxes = {
    byPeer: new Map<string, PeerInbox>(),
    resolve: (opts?: { fresh?: boolean }) => state.lookup(opts),
  };
  return Object.assign(state, { inboxes });
});

vi.mock("@nostrify/react", () => ({
  useNostr: () => ({
    nostr: {
      relay: (url: string) => ({
        query: async () => [],
        event: async (wrap: NostrEvent) => {
          h.published.push({ url, wrap });
          const refusal = h.refuse.get(url);
          if (refusal) throw new Error(refusal);
        },
      }),
      // The sender's own copy.
      group: () => ({ event: async () => undefined }),
    },
  }),
}));

vi.mock("@/contexts/AppContext", () => ({
  effectiveDmRelays: () => [OWN],
}));

vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: {} }),
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    user: { pubkey: h.self, method: "nsec", signer: h.signer },
  }),
}));

vi.mock("@/hooks/useDecryptConsent", () => ({
  useDecryptConsent: () => ({ consent: "allowed", declined: false }),
}));

vi.mock("@/hooks/useDmRelayList", () => ({
  useDmRelayList: () => ({ relays: [], hasList: false, isLoading: false }),
  usePeerInboxes: () => h.inboxes,
}));

vi.mock("@/hooks/useEventStore", () => ({
  useEventStore: () => Promise.resolve({ event: async () => undefined }),
}));

vi.mock("@/hooks/useMuteList", () => ({
  useMutedPubkeys: () => ({ mutedPubkeys: new Set(), ready: true }),
}));

vi.mock("@/hooks/useReactions", () => ({
  customEmojiReactionTags: () => [],
}));

vi.mock("@/lib/bulkDecryptGate", () => ({
  mayBulkDecrypt: async () => true,
  signerNeedsApproval: () => false,
}));

vi.mock("@/lib/nip17/threadSnapshot", () => ({
  persistDm17ThreadSnapshot: async () => undefined,
  prewarmDm17ThreadSnapshot: async () => undefined,
}));

vi.mock("@/lib/webPushState", () => ({
  markOwnWebPushEvent: async () => undefined,
}));

vi.mock("@/wire/useWireScopes", () => ({
  useWireScopes: () => undefined,
}));

vi.mock("@/wire/notify", () => ({
  dm17NotifyCandidates: () => [],
  feedNotifyCandidates: () => undefined,
  noteWrapsOpened: () => undefined,
}));

vi.mock("@/lib/nip17/dm17Store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/nip17/dm17Store")>();
  return {
    ...actual,
    queryDm17Thread: async () => [],
    queryDm17Rumor: async () => undefined,
    queryDm17Timer: async () => 0,
    readDm17Cursor: async () => undefined,
    readDm17SeenWrapIds: async () => [],
    updateDm17Cursor: async () => undefined,
    writeDm17Rumors: async (_self: string, opened: OpenedDm[]) => {
      h.written.push(...opened);
    },
    writeDm17SeenWrapIds: async () => undefined,
    sweepExpiredDm17Rumors: async () => 0,
  };
});

import { useDm17Thread } from "@/hooks/useDm17";
import { KIND_DM_CHAT } from "@/lib/nip17/protocol";

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function inboxAt(...relays: string[]): ReadonlyMap<string, PeerInbox> {
  return new Map([[h.peer, { relays, confirmed: true }]]);
}

async function renderThread() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const rendered = renderHook(() => useDm17Thread(h.peer), { wrapper: wrapperFor(client) });
  await waitFor(() => expect(rendered.result.current.canSend).toBe(true));
  return rendered;
}

/** The rumor id of the chat message the send wrote, once it is stored. */
async function sentMessageId(): Promise<string> {
  await waitFor(() => expect(h.written.some((row) => row.kind === KIND_DM_CHAT)).toBe(true));
  return h.written.find((row) => row.kind === KIND_DM_CHAT)!.rumorId;
}

beforeEach(() => {
  const sk = generateSecretKey();
  h.self = getPublicKey(sk);
  h.peer = getPublicKey(generateSecretKey());
  h.signer = new NSecSigner(sk);
  h.written = [];
  h.published = [];
  h.refuse = new Map();
  h.lookup = async () => inboxAt(INBOX);
});

describe("NIP-17 inbox delivery", () => {
  it("waits for an inbox lookup still running instead of sending to the sender's relays alone", async () => {
    let finishLookup!: (inboxes: ReadonlyMap<string, PeerInbox>) => void;
    h.lookup = () => new Promise((resolve) => (finishLookup = resolve));
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    // Nothing goes out while the lookup is still out.
    expect(h.published).toEqual([]);

    await act(async () => finishLookup(inboxAt(INBOX)));
    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([INBOX, OWN]));
    expect(h.published[0].wrap.tags).toContainEqual(["p", h.peer]);
  });

  it("marks a sent message whose recipient's inbox refused it, with the relay's reason", async () => {
    h.refuse.set(INBOX, "pow: difficulty 0 is less than 16");
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();

    await waitFor(() => expect(result.current.inboxMissFor(id)).toBeDefined());
    // Stored on the sender's relay, so not a failed send.
    expect(result.current.sendStatusFor(id)).toBeUndefined();
    expect(result.current.inboxMissFor(id)).toEqual({
      rumorIds: [id],
      recipients: [{
        pubkey: h.peer,
        cause: "refused",
        refusals: [{ url: INBOX, reason: "pow: difficulty 0 is less than 16" }],
      }],
      group: false,
      retrying: false,
    });
  });

  it("marks a message to someone with no inbox list", async () => {
    h.lookup = async () => new Map([[h.peer, { relays: [], confirmed: true }]]);
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();

    await waitFor(() => expect(result.current.inboxMissFor(id)?.recipients).toEqual([
      { pubkey: h.peer, cause: "no-inbox" },
    ]));
    expect(h.published.map(({ url }) => url)).toEqual([OWN]);
  });

  it("leaves a message their inbox took unmarked", async () => {
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();

    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([INBOX, OWN]));
    expect(result.current.inboxMissFor(id)).toBeUndefined();
  });

  it("retries to the recipient's inbox alone, after looking it up again", async () => {
    h.refuse.set(INBOX, "blocked: not taking DMs today");
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();
    await waitFor(() => expect(result.current.inboxMissFor(id)).toBeDefined());

    const NEW_INBOX = "wss://new-inbox.test";
    const lookups: Array<boolean | undefined> = [];
    h.lookup = async (opts) => {
      lookups.push(opts?.fresh);
      return inboxAt(NEW_INBOX);
    };
    h.published = [];

    act(() => result.current.retryInbox(id));
    await waitFor(() => expect(result.current.inboxMissFor(id)).toBeUndefined());

    expect(lookups).toEqual([true]);
    // Our own relays hold the first copy.
    expect(h.published.map(({ url }) => url)).toEqual([NEW_INBOX]);
    expect(h.published[0].wrap.tags).toContainEqual(["p", h.peer]);
  });
});
