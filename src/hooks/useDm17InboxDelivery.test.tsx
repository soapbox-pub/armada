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
import { getPow } from "nostr-tools/nip13";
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
    /** The thread as the store holds it. */
    rows: [] as OpenedDm[],
    published: [] as Array<{ url: string; wrap: NostrEvent }>,
    /** A relay's refusal, by URL; absent relays accept. */
    refuse: new Map<string, string>(),
    /** Our own relays take nothing. */
    offline: false,
    /** NIP-13 bits a relay refuses a wrap without. */
    needPow: new Map<string, number>(),
    /** What a relay's NIP-11 document says when asked, and what a stored one says. */
    askedFloors: new Map<string, number>(),
    storedFloors: new Map<string, number>(),
    /** The inbox lookup, swapped per test. */
    lookup: (async () => new Map()) as (opts?: { fresh?: boolean; forSend?: boolean }) => Promise<ReadonlyMap<string, PeerInbox>>,
  };
  // Stable, like the hook's own `resolve`, which reads the current lookup when called.
  const inboxes = {
    byPeer: new Map<string, PeerInbox>(),
    resolve: (opts?: { fresh?: boolean; forSend?: boolean }) => state.lookup(opts),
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
          const need = h.needPow.get(url) ?? 0;
          if (getPow(wrap.id) < need) throw new Error(`pow: ${need} bits required`);
          const refusal = h.refuse.get(url);
          if (refusal) throw new Error(refusal);
        },
      }),
      // The sender's own copy.
      group: () => ({
        event: async () => {
          if (h.offline) throw new Error("no relay");
        },
      }),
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

vi.mock("@/hooks/useRelayInfo", () => ({
  relayMaxLimit: async () => undefined,
  relayPowFloor: async (url: string) => h.storedFloors.get(url),
  askRelayPowFloor: async (url: string) => h.askedFloors.get(url),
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
    queryDm17Thread: async () => h.rows,
    queryDm17Rumor: async () => undefined,
    queryDm17Timer: async () => 0,
    readDm17Cursor: async () => undefined,
    readDm17SeenWrapIds: async () => [],
    updateDm17Cursor: async () => undefined,
    writeDm17Rumors: async (_self: string, opened: OpenedDm[]) => {
      h.written.push(...opened);
    },
    noteDm17SeenWrapIds: () => undefined,
    forgetDm17SeenWrapLogs: () => undefined,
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
  h.rows = [];
  h.published = [];
  h.refuse = new Map();
  h.offline = false;
  h.needPow = new Map();
  h.askedFloors = new Map();
  h.storedFloors = new Map();
  h.inboxes.byPeer = new Map();
  h.lookup = async () => inboxAt(INBOX);
});

/** The `nonce` tag's committed target, which is what a NIP-13 relay counts. */
function powTarget(wrap: NostrEvent): number {
  return Number(wrap.tags.find(([name]) => name === "nonce")?.[2] ?? 0);
}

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
    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([INBOX]));
    expect(h.published[0].wrap.tags).toContainEqual(["p", h.peer]);
  });

  it("reads a stranger's own relays for their inbox before sending, rather than keeping the message on ours", async () => {
    // Their list isn't on the sender's relays; it is on the relays they named, which only a
    // send-time lookup reads.
    h.lookup = async (opts) => opts?.forSend
      ? inboxAt(INBOX)
      : new Map([[h.peer, { relays: [], confirmed: true, unasked: ["wss://their-outbox.example"] }]]);
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([INBOX]));
  });

  it("marks a sent message whose recipient's inbox refused it, with the relay's reason", async () => {
    h.refuse.set(INBOX, "blocked: members only");
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();

    await waitFor(() => expect(result.current.inboxMissFor(id)).toBeDefined());
    // The sender's own copy is stored, so not a failed send.
    expect(result.current.sendStatusFor(id)).toBeUndefined();
    expect(result.current.inboxMissFor(id)).toEqual({
      rumorIds: [id],
      recipients: [{
        pubkey: h.peer,
        cause: "refused",
        refusals: [{ url: INBOX, reason: "blocked: members only" }],
      }],
      group: false,
      retrying: false,
    });
  });

  it("tells of someone known to list no inbox above the composer, not on each message", async () => {
    const none = new Map([[h.peer, { relays: [], confirmed: true }]]);
    h.inboxes.byPeer = none;
    h.lookup = async () => none;
    const { result } = await renderThread();
    expect(result.current.withoutInbox).toEqual([h.peer]);

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();
    await waitFor(() => expect(h.published.map(({ url }) => url)).toEqual([OWN]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(result.current.inboxMissFor(id)).toBeUndefined();
  });

  it("tells nothing of a missing inbox once they answered a message of ours", async () => {
    const none = new Map([[h.peer, { relays: [], confirmed: true }]]);
    h.inboxes.byPeer = none;
    h.lookup = async () => none;
    const row = (author: string, createdAt: number): OpenedDm => ({
      rumorId: `${author.slice(0, 8)}${createdAt}`, author, kind: KIND_DM_CHAT, content: "hi",
      tags: [], createdAt, peers: [h.self, h.peer], wrapId: "",
    });
    h.rows = [row(h.peer, 100), row(h.self, 200)];
    const before = await renderThread();
    await waitFor(() => expect(before.result.current.messages).toHaveLength(2));
    // Writing first says nothing about reading ours.
    expect(before.result.current.withoutInbox).toEqual([h.peer]);
    before.unmount();

    h.rows = [...h.rows, row(h.peer, 300)];
    const { result } = await renderThread();
    await waitFor(() => expect(result.current.messages).toHaveLength(3));
    expect(result.current.withoutInbox).toEqual([]);
  });

  it("sends a message to someone with no inbox to the relays they read, and ours", async () => {
    const THEIRS = "wss://they-read.test";
    const none = new Map([[h.peer, { relays: [], confirmed: true, fallback: [THEIRS] }]]);
    h.inboxes.byPeer = none;
    h.lookup = async () => none;
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([OWN, THEIRS].sort()));
  });

  it("fails a send nothing took a copy of", async () => {
    h.offline = true;
    h.refuse.set(INBOX, "blocked: members only");
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    const [{ rumorId }] = result.current.messages;
    await waitFor(() => expect(result.current.sendStatusFor(rumorId)).toBe("failed"));
  });

  it("finishes the inbox lookup once when the user starts writing", async () => {
    const lookups: unknown[] = [];
    h.lookup = async (opts) => {
      lookups.push(opts);
      return inboxAt(INBOX);
    };
    const { result } = await renderThread();
    expect(lookups).toEqual([]);

    await act(async () => {
      result.current.lookUpInboxes();
      result.current.lookUpInboxes();
    });
    expect(lookups).toEqual([{ forSend: true }]);
  });

  it("tells nothing of an inbox a lookup got no answer about, above the composer or on the message", async () => {
    // A relay asked didn't answer, so they may well have one; the send goes where they read.
    const THEIRS = "wss://they-read.test";
    h.lookup = async () => new Map([[h.peer, { relays: [], confirmed: false, fallback: [THEIRS] }]]);
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();
    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([OWN, THEIRS].sort()));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(result.current.withoutInbox).toEqual([]);
    expect(result.current.inboxMissFor(id)).toBeUndefined();
  });

  it("mines the wrap again to what the inbox relay asks after it refuses for work", async () => {
    h.needPow.set(INBOX, 8);
    h.askedFloors.set(INBOX, 8);
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();

    await waitFor(() => expect(h.published.filter(({ url }) => url === INBOX)).toHaveLength(2));
    const [first, second] = h.published.filter(({ url }) => url === INBOX).map(({ wrap }) => wrap);
    expect(powTarget(first)).toBe(0);
    expect(powTarget(second)).toBe(8);
    expect(getPow(second.id)).toBeGreaterThanOrEqual(8);
    // A fresh wrap of the same seal: only the inbox needed it.
    expect(second.id).not.toBe(first.id);
    expect(h.published.some(({ url }) => url === OWN)).toBe(false);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(result.current.inboxMissFor(id)).toBeUndefined();
  });

  it("mines before the first try where the inbox relay's stored document asks for work", async () => {
    h.needPow.set(INBOX, 8);
    h.storedFloors.set(INBOX, 8);
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    await sentMessageId();

    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([INBOX]));
    expect(powTarget(h.published[0].wrap)).toBe(8);
  });

  it("keeps the miss when the refusing relay doesn't say how much work it wants", async () => {
    h.needPow.set(INBOX, 8);
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();

    await waitFor(() => expect(result.current.inboxMissFor(id)?.recipients).toEqual([
      { pubkey: h.peer, cause: "refused", refusals: [{ url: INBOX, reason: "pow: 8 bits required" }] },
    ]));
    expect(h.published.filter(({ url }) => url === INBOX)).toHaveLength(1);
  });

  it("leaves a message their inbox took unmarked", async () => {
    const { result } = await renderThread();

    await act(async () => {
      await result.current.send("hello");
    });
    const id = await sentMessageId();

    await waitFor(() => expect(h.published.map(({ url }) => url).sort()).toEqual([INBOX]));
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
    expect(h.published.map(({ url }) => url)).toEqual([NEW_INBOX]);
    expect(h.published[0].wrap.tags).toContainEqual(["p", h.peer]);
  });
});
