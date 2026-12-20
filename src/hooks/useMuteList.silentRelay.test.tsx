/**
 * After a local wipe (no mute seed), one account relay that opens and never answers
 * must not hold the mute config unready forever: it gates DM push registration.
 * The real relay reads (`queryExplicitRelaysWithStatus`) run against a faked pool.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useMutedPubkeysSource } from "@/hooks/useMuteList";

import type { NostrEvent } from "@nostrify/nostrify";
import type { ReactNode } from "react";

const SELF = "a".repeat(64);

const h = vi.hoisted(() => ({
  query: vi.fn<(...args: unknown[]) => Promise<NostrEvent[]>>(),
  publish: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  readFolded: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  writeFolded: vi.fn<(...args: unknown[]) => Promise<void>>(),
  user: undefined as { pubkey: string; signer: { nip44: typeof nip44 } } | undefined,
}));

// One relay answers with no mute list; the other opens and never sends EOSE.
const SILENT = "wss://silent.example/";
vi.mock("@nostrify/react", () => ({
  useNostr: () => ({
    nostr: {
      relay: (url: string) => ({
        query: (_filters: unknown, opts: { signal: AbortSignal }) =>
          url.replace(/\/$/, "") === SILENT.replace(/\/$/, "")
            ? new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }))
            : Promise.resolve([]),
      }),
    },
  }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: h.user }),
}));
const appConfig = vi.hoisted(() => ({
  useAppRelays: true,
  appRelays: ["wss://app.example/", "wss://silent.example/"],
  useUserRelays: false,
  relayMetadata: {
    relays: [
      { url: "wss://app.example/", read: true, write: true },
      { url: "wss://silent.example/", read: true, write: true },
    ],
    updatedAt: 1,
    pubkey: "a".repeat(64),
  },
}));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: appConfig }),
}));
vi.mock("@/hooks/useAppConfigField", () => ({
  useAppConfigGetter: () => () => appConfig,
}));
vi.mock("@/hooks/useNostrPublish", () => ({
  useNostrPublish: () => ({ mutateAsync: h.publish }),
}));
vi.mock("@/lib/foldedCache", () => ({
  readFolded: (...args: unknown[]) => h.readFolded(...args),
  writeFolded: (...args: unknown[]) => h.writeFolded(...args),
}));
/** Reversible fake NIP-44: ciphertext is `enc:` + plaintext. */
const nip44 = {
  encrypt: async (_pk: string, plaintext: string) => `enc:${plaintext}`,
  decrypt: async (_pk: string, ciphertext: string) => {
    if (!ciphertext.startsWith("enc:")) throw new Error("bad ciphertext");
    return ciphertext.slice(4);
  },
};


function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useMutedPubkeysSource with one silent account relay", () => {
  beforeEach(() => {
    h.readFolded.mockReset().mockResolvedValue(undefined); // local data cleared: no mute seed
    h.writeFolded.mockReset().mockResolvedValue(undefined);
    h.user = { pubkey: SELF, signer: { nip44 } };
  });

  it("is ready to configure push once another relay answered, though not to prune", async () => {
    const view = renderHook(() => useMutedPubkeysSource(), { wrapper });
    // Past the read's 6 s deadline, which the silent relay never meets.
    await waitFor(() => expect(view.result.current.configReady).toBe(true), { timeout: 9_000 });
    expect(view.result.current.wireReady).toBe(false);
  }, 15_000);
});
