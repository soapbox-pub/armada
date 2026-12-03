// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

const h = vi.hoisted(() => ({
  plane: new Map<string, Array<Record<string, unknown>>>(),
  /** What the store would count, when it differs from the rows `queryPlane` hands out. */
  count: new Map<string, number>(),
  reads: 0,
  snapshot: new Map<string, unknown>(),
  /** What the next catch-up sweep brings back fresh. */
  fresh: [] as Array<Record<string, unknown>>,
  folded: [] as number[],
  /** How long a store read takes: at boot on a phone, seconds behind other reads. */
  readDelayMs: 0,
}));
vi.mock("@/lib/foldedCache", async (orig) => ({
  ...(await orig<typeof import("@/lib/foldedCache")>()),
  readFoldedShared: async (key: string) => h.snapshot.get(key),
  writeFolded: async () => undefined,
}));
vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: { relay: () => ({ query: async () => [] }) } }) }));
vi.mock("@/concord/lib/planeSync", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/planeSync")>()),
  sweepControl: async (_nostr: unknown, _community: unknown, opts?: { onFresh?: (fresh: unknown[]) => void }) => {
    await new Promise((r) => setTimeout(r, 5));
    if (h.fresh.length > 0) opts?.onFresh?.(h.fresh.map((r) => ({ ...r })));
  },
}));
vi.mock("@/concord/lib/control", async (orig) => {
  const real = await orig<typeof import("@/concord/lib/control")>();
  return {
    ...real,
    openControlEditions: (opened: Parameters<typeof real.openControlEditions>[0]) => (h.folded.push(opened.length), real.openControlEditions(opened)),
  };
});
vi.mock("@/concord/lib/rumorStore", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/rumorStore")>()),
  queryPlane: async (idHex: string) => {
    h.reads++;
    if (h.readDelayMs > 0) await new Promise((r) => setTimeout(r, h.readDelayMs));
    return (h.plane.get(idHex) ?? []).map((r) => ({ ...r }));
  },
  countPlane: async (idHex: string) => h.count.get(idHex) ?? h.plane.get(idHex)?.length ?? 0,
  readControlSnapshot: async () => undefined,
}));

import { clearControlPlaneMemory, readLivePause, useControlFold } from "@/concord/hooks/useControlPlane";
import { clearDeferredFoldMemory } from "@/concord/hooks/useDeferredFold";
import { controlFoldKey, type FoldedControl } from "@/concord/lib/control";
import { bytesToHex } from "@/concord/lib/derive";
import { emitWireScopes } from "@/wire/bus";

import type { Community } from "@/concord/lib/types";

function communityOf(fill: number): Community {
  const root = new Uint8Array(32).fill(fill);
  const id = new Uint8Array(32).fill(fill + 1);
  return {
    id, idHex: bytesToHex(id), owner: "a".repeat(64), ownerSalt: new Uint8Array(32), root,
    rootEpoch: 0n, heldRoots: [{ epoch: 0n, key: root }], privateChannels: [], relays: [], name: "test",
  } as unknown as Community;
}

const wrapperFor = (queryClient: QueryClient) =>
  ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Fold `community` as an open one does, then forget everything a restart forgets but the snapshot. */
async function foldThenRestart(community: Community): Promise<FoldedControl> {
  const { result, unmount } = renderHook(() => useControlFold(community, true), { wrapper: wrapperFor(newClient()) });
  await waitFor(() => expect(result.current.data).toBeDefined());
  const folded = result.current.data!;
  unmount();
  clearControlPlaneMemory();
  clearDeferredFoldMemory();
  h.snapshot.set(controlFoldKey(community.idHex), folded);
  h.reads = 0;
  return folded;
}

beforeEach(() => {
  h.plane.clear();
  h.count.clear();
  h.snapshot.clear();
  h.reads = 0;
  h.fresh = [];
  h.folded = [];
  h.readDelayMs = 0;
});

describe("a background community's fold at boot", () => {
  it("shows the snapshot without reading the plane when the snapshot is the store's fold", async () => {
    const community = communityOf(41);
    h.plane.set(community.idHex, [{ rumorId: "e".repeat(64), kind: 3308, tags: [], content: "", author: community.owner, ms: 0, createdAt: 0 }]);
    const folded = await foldThenRestart(community);
    expect(folded.storeMark).toBeDefined();

    const { result } = renderHook(() => useControlFold(community, false), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(result.current.data).toBe(folded));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(h.reads).toBe(0);
    expect(result.current.data).toBe(folded);
  });

  it("reads and folds the plane when the store holds rows the snapshot didn't", async () => {
    const community = communityOf(51);
    h.plane.set(community.idHex, [{ rumorId: "e".repeat(64), kind: 3308, tags: [], content: "", author: community.owner, ms: 0, createdAt: 0 }]);
    const folded = await foldThenRestart(community);
    h.count.set(community.idHex, 2);

    const { result } = renderHook(() => useControlFold(community, false), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(h.reads).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.data).not.toBe(folded));
  });

  it("reads and folds the plane when its private channels changed since", async () => {
    const community = communityOf(61);
    h.plane.set(community.idHex, []);
    await foldThenRestart(community);
    const moved = { ...community, privateChannels: [{ id: new Uint8Array(32).fill(9), epoch: 0n }] } as unknown as Community;

    renderHook(() => useControlFold(moved, false), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(h.reads).toBeGreaterThan(0));
  });

  it("reads the plane once its control stream rings", async () => {
    const community = communityOf(71);
    h.plane.set(community.idHex, []);
    await foldThenRestart(community);

    renderHook(() => useControlFold(community, false), { wrapper: wrapperFor(newClient()) });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(h.reads).toBe(0);
    act(() => emitWireScopes([`c2ctl:${community.idHex}`]));
    await waitFor(() => expect(h.reads).toBeGreaterThan(0));
  });

  it("marks no fold that holds a copy the store may not have", async () => {
    const community = communityOf(81);
    h.plane.set(community.idHex, [{ rumorId: "f".repeat(64), kind: 3308, tags: [], content: "", author: community.owner, ms: 0, createdAt: 0, wrapId: "b".repeat(64) }]);
    const folded = await foldThenRestart(community);
    expect(folded.storeMark).toBeUndefined();
  });

  it("answers the first live-pause read from a covering snapshot, and folds the plane once it isn't", async () => {
    const community = communityOf(91);
    h.plane.set(community.idHex, []);
    await foldThenRestart(community);

    expect(await readLivePause(community, 0)).toBeUndefined();
    expect(h.reads).toBe(0);
    h.count.set(community.idHex, 1);
    emitWireScopes([`c2ctl:${community.idHex}`]);
    await new Promise((r) => setTimeout(r, 50));
    expect(await readLivePause(community, 0)).toBeUndefined();
    expect(h.reads).toBe(1);
  });

  it("holds an open community on a covering snapshot until its sweep brings something, then folds it with the store", async () => {
    const community = communityOf(101);
    const row = (id: string, extra: Record<string, unknown> = {}) => ({ rumorId: id.repeat(64), kind: 3308, tags: [], content: "", author: community.owner, ms: 0, createdAt: 0, ...extra });
    h.plane.set(community.idHex, [row("1")]);
    const folded = await foldThenRestart(community);

    const { result, unmount } = renderHook(() => useControlFold(community, true), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(result.current.data).toBe(folded));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(h.reads).toBe(0);
    unmount();

    h.folded = [];
    h.fresh = [row("2", { wrapId: "c".repeat(64) })];
    h.readDelayMs = 400;
    const events: Array<Array<{ rumorId: string }>> = [];
    const client = newClient();
    client.getQueryCache().subscribe(() => {
      const data = client.getQueryData<Array<{ rumorId: string }>>(["concord", "control", community.idHex, "0"]);
      if (data) events.push(data);
    });
    const again = renderHook(() => useControlFold(community, true), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(h.folded.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(h.reads).toBeGreaterThan(0);
    // No fold saw the fresh row without the stored one.
    expect(h.folded.every((n) => n === 2)).toBe(true);
    await waitFor(() => expect(again.result.current.data).toBeDefined());
    expect(again.result.current.data).not.toBe(folded);
    expect(new Set(events.at(-1)!.map((e) => e.rumorId))).toEqual(new Set(["1".repeat(64), "2".repeat(64)]));
  });
});
