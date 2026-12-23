import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NostrEvent } from "@nostrify/nostrify";

import { useZapReceipts } from "@/hooks/useZapReceipts";

const aliceSk = generateSecretKey();
const alice = getPublicKey(aliceSk);
const mallorySk = generateSecretKey();
const mallory = getPublicKey(mallorySk);
const zapperSk = generateSecretKey();
// Each wallet's receipts are signed by a key its LNURL server names.
const aliceWalletSk = generateSecretKey();

const profile = (sk: Uint8Array, lud16: string) =>
  finalizeEvent({ kind: 0, created_at: 1, tags: [], content: JSON.stringify({ lud16 }) }, sk);
const profiles = [profile(aliceSk, "alice@alice.test"), profile(mallorySk, "mallory@mallory.test")];

let stored: NostrEvent[] = [];

vi.mock("@nostrify/react", () => ({
  useNostr: () => ({
    nostr: {
      query: async (filters: Array<{ kinds?: number[]; authors?: string[] }>) =>
        filters.some((f) => f.kinds?.includes(0))
          ? profiles.filter((p) => filters.some((f) => f.authors?.includes(p.pubkey)))
          : [],
      req: async function* () {},
    },
  }),
}));
vi.mock("@/hooks/useEventStore", () => ({
  useEventStore: () => Promise.resolve({ query: async () => stored }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useEsploraApis", () => ({ useEsploraApis: () => [] }));

// BOLT11 spec vector for 20 mBTC (2,000,000 sats).
const BOLT11 =
  "lnbc20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqhp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqs9qrsgq7ea976txfraylvgzuxs8kgcw23ezlrszfnh8r6qtfpr6cxga50aj6txm9rxrydzd06dfeawfk6swupvz4erwnyutnjq7x39ymw6j38gp7ynn44";

function receipt(opts: { walletSk: Uint8Array; zapperSk: Uint8Array; recipient: string; target: string }): NostrEvent {
  const request = finalizeEvent(
    { kind: 9734, created_at: 2, content: "", tags: [["p", opts.recipient], ["e", opts.target]] },
    opts.zapperSk,
  );
  return finalizeEvent(
    {
      kind: 9735,
      created_at: 3,
      content: "",
      tags: [["p", opts.recipient], ["e", opts.target], ["bolt11", BOLT11], ["description", JSON.stringify(request)]],
    },
    opts.walletSk,
  );
}

function render(ids: string[], authorOf: (id: string) => string | undefined) {
  vi.stubGlobal("fetch", (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const nostrPubkey = url.host === "alice.test" ? getPublicKey(aliceWalletSk) : url.host === "mallory.test" ? mallory : null;
    if (!nostrPubkey) throw new Error("unreachable");
    return new Response(JSON.stringify({
      tag: "payRequest", callback: `https://${url.host}/cb`, minSendable: 1000, maxSendable: 1e12,
      metadata: "[]", allowsNostr: true, nostrPubkey,
    }));
  }) as typeof fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  return renderHook(() => useZapReceipts("nip29:wss://relay.test:g", ids, authorOf), { wrapper });
}

describe("useZapReceipts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    stored = [];
  });

  it("counts a receipt from the message author's wallet", async () => {
    const msg = "11".repeat(32);
    stored = [receipt({ walletSk: aliceWalletSk, zapperSk, recipient: alice, target: msg })];
    const { result } = render([msg], (id) => (id === msg ? alice : undefined));
    await waitFor(() => expect(result.current.zapsFor(msg)?.tally.totalSats).toBe(2_000_000));
  });

  it("doesn't count a receipt paying someone other than the message's author", async () => {
    const msg = "22".repeat(32);
    const own = "33".repeat(32);
    // Mallory's own wallet vouches for a zap paying her, aimed at Alice's message;
    // the same kind of receipt on her own message still counts (her wallet's word).
    stored = [
      receipt({ walletSk: mallorySk, zapperSk: mallorySk, recipient: mallory, target: msg }),
      receipt({ walletSk: mallorySk, zapperSk: mallorySk, recipient: mallory, target: own }),
    ];
    const authors = new Map([[msg, alice], [own, mallory]]);
    const { result } = render([msg, own], (id) => authors.get(id));
    await waitFor(() => expect(result.current.zapsFor(own)?.tally.count).toBe(1));
    expect(result.current.zapsFor(msg)).toBeUndefined();
  });

  it("doesn't count a zap on a message whose author isn't known", async () => {
    const msg = "44".repeat(32);
    const known = "55".repeat(32);
    stored = [
      receipt({ walletSk: aliceWalletSk, zapperSk, recipient: alice, target: msg }),
      receipt({ walletSk: aliceWalletSk, zapperSk, recipient: alice, target: known }),
    ];
    const { result } = render([msg, known], (id) => (id === known ? alice : undefined));
    await waitFor(() => expect(result.current.zapsFor(known)?.tally.count).toBe(1));
    expect(result.current.zapsFor(msg)).toBeUndefined();
  });
});
