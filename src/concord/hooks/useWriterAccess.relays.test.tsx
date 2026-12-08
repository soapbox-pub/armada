/**
 * A fresh install collecting its writer key for a Channel that takes posts only from writers,
 * while the Community's relays are busy: one serves the access plane, one refuses every REQ,
 * one never answers. A member collecting what was delivered to it checks each delivery on its
 * own, so the key the one relay serves unlocks posting without waiting on the others. Runs the
 * member's whole path over the Vector fixture: the plane read, the delivered key decrypted,
 * `useCanPost`.
 */
import type { NostrFilter } from "@nostrify/nostrify";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { decrypt as nip44Decrypt, getConversationKey } from "nostr-tools/nip44";
import type { NostrEvent } from "nostr-tools/pure";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Community } from "@/concord/lib/types";

const h = vi.hoisted(() => ({ nostr: undefined as unknown, user: undefined as unknown, folded: undefined as unknown }));
vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: h.nostr }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: h.user }) }));
// The Control Plane already read, as it is for a member who sees the Channel.
vi.mock("@/concord/hooks/useControlPlane", () => ({ useControlFold: () => ({ data: h.folded }) }));
vi.mock("@/concord/hooks/useGuestbook", () => ({ useGuestbook: () => ({}) }));

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();

const { ACCESS_QUORUM_GRACE_MS } = await import("@/concord/hooks/useChannelAccess");
const { useCanPost, useWriterAccess } = await import("@/concord/hooks/useWriterAccess");
const { foldControlState, openControlWraps } = await import("@/concord/lib/control");
const { controlGroupKey, hex32 } = await import("@/concord/lib/derive");
const actors = (await import("@/concord/lib/fixtures/cord25/writers.actors.json")).default;
const fixture = (await import("@/concord/lib/fixtures/cord25/writers.json")).default;

const events = fixture.events as unknown as NostrEvent[];
const SERVES = "wss://serves.test";
const REFUSES = "wss://refuses.test";
const SILENT = "wss://silent.test";

/** What a relay holding every fixture event answers: newest first, each filter honored. */
function stored(filters: NostrFilter[]): NostrEvent[] {
  const out = new Map<string, NostrEvent>();
  for (const f of filters) {
    events
      .filter((e) => (!f.ids || f.ids.includes(e.id)) && (!f.authors || f.authors.includes(e.pubkey)) && (!f.kinds || f.kinds.includes(e.kind)) && (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until))
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
      .slice(0, f.limit ?? Infinity)
      .forEach((e) => out.set(e.id, e));
  }
  return [...out.values()];
}

const relay = (url: string) => ({
  query: (filters: NostrFilter[], opts?: { signal?: AbortSignal }) => {
    if (url === SERVES) return Promise.resolve(stored(filters));
    if (url === REFUSES) return Promise.reject(new Error("CLOSED: rate-limited: too many concurrent REQs"));
    // A socket queued behind a backlog: only giving up on it ends the REQ.
    return new Promise<never>((_, reject) => opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  },
});

/** Whether the composer unlocks, with the collection running beside it as `CommunityDuties` runs it. */
function useMemberPosting(community: Community): boolean {
  useWriterAccess(community);
  return useCanPost(community, actors.general);
}

afterEach(() => vi.useRealTimers());

describe("collecting a writer key on a fresh install, while the relays are busy", () => {
  it("unlocks posting from the one relay serving the key, before the grace for the others runs out", async () => {
    vi.useFakeTimers();
    const c = fixture.community;
    const community = {
      id: hex32(c.id),
      idHex: c.id,
      owner: c.owner,
      root: hex32(c.root),
      rootEpoch: BigInt(c.root_epoch),
      heldRoots: [{ epoch: BigInt(c.root_epoch), key: hex32(c.root) }],
      privateChannels: [],
      relays: [SERVES, REFUSES, SILENT],
      name: "",
      ownerSalt: new Uint8Array(32),
    } as unknown as Community;
    const read = controlGroupKey(hex32(c.root), hex32(c.id), BigInt(c.root_epoch));
    h.folded = foldControlState(openControlWraps(events, [{ pk: c.control_pk!, get convKey() { return read.convKey; }, restricted: true }]), hex32(c.id), c.owner);
    const sk = hex32(actors.member_secret);
    h.user = { pubkey: actors.member, signer: { nip44: { decrypt: async (pk: string, wrapped: string) => nip44Decrypt(wrapped, getConversationKey(sk, pk)) } } };
    h.nostr = { relay };

    // The app's query defaults (src/App.tsx), retries included.
    const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 60_000, gcTime: 300_000, networkMode: "always" } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useMemberPosting(community), { wrapper });
    expect(result.current).toBe(false);

    const start = Date.now();
    while (!result.current && Date.now() - start < ACCESS_QUORUM_GRACE_MS) await act(() => vi.advanceTimersByTimeAsync(250));
    expect(result.current).toBe(true);
    expect(Date.now() - start).toBeLessThan(ACCESS_QUORUM_GRACE_MS);
  });
});
