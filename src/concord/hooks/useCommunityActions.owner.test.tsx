/**
 * A join that names the owner its community must have (the Discord import
 * wizard, opening the community its owner just founded): an invite to anyone
 * else's is refused before anything is recorded, by either join path.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate } from "nostr-tools/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

import type { NostrFilter } from "@nostrify/nostrify";

import { mintCommunity } from "@/concord/lib/community";
import { answerWithGenesis, genesisWrap } from "@/test/concordEditions";
import { bytesToHex } from "@/concord/lib/derive";
import {
  buildBundleEvent,
  buildInviteUrl,
  mintLinkSigner,
  mintToken,
  parseInviteLink,
  type InviteBundle,
} from "@/concord/lib/invite";

import { isJoinRejected, UnexpectedCommunityError, useCommunityActions } from "./useCommunityActions";

const h = vi.hoisted(() => ({
  user: undefined as unknown,
  nostr: undefined as unknown,
  ops: [] as string[],
  graveAt: undefined as number | undefined,
  probes: 0,
  blocked: new Set<string>(),
  refreshes: 0,
}));

vi.mock("@/lib/blocklistStore", () => ({
  isBlockedNow: (id: string) => h.blocked.has(id),
  refreshBlocklist: async () => {
    h.refreshes += 1;
  },
}));

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: h.nostr }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: h.user }) }));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: { appRelays: ["wss://relay.test"] } }),
}));
vi.mock("@/hooks/useToast", () => ({ toast: () => undefined }));
vi.mock("@/concord/hooks/useControlPlane", () => ({
  useControlFold: () => ({ data: undefined }),
  useDissolved: () => ({ data: undefined }),
  citationFor: () => undefined,
  invalidateControl: () => undefined,
  publishEdition: async () => {
    h.ops.push("edition");
  },
  markDissolvedLocally: async () => {
    h.ops.push("mark");
  },
  probeCommunityDissolved: async () => {
    h.probes += 1;
    return h.graveAt;
  },
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({
  useCommunityEntry: () => undefined,
  useUpdateCommunityList: () => ({
    mutateAsync: async (write: { type: string; entry?: unknown }) => {
      h.ops.push(`list:${write.type}`);
      return { entries: write.entry ? [write.entry] : [], tombstones: [] };
    },
  }),
}));
vi.mock("@/concord/hooks/useGuestbook", () => ({
  useGuestbookPublisher: () => ({ mutateAsync: async () => undefined }),
}));

const RELAY = "wss://relay.test";

function signer() {
  const sk = generateSecretKey();
  return {
    pubkey: getPublicKey(sk),
    signer: {
      getPublicKey: async () => getPublicKey(sk),
      signEvent: async (t: EventTemplate) => finalizeEvent(t, sk),
      nip44: {},
    },
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** A live invite to a freshly minted community, and a pool that vends its bundle. */
async function liveInvite(overrides: Partial<InviteBundle> = {}) {
  const ownerSk = generateSecretKey();
  const { community } = mintCommunity("Fleet", getPublicKey(ownerSk), [RELAY]);
  const bundle: InviteBundle = {
    community_id: community.idHex,
    owner: community.owner,
    owner_salt: bytesToHex(community.ownerSalt),
    community_root: bytesToHex(community.root),
    root_epoch: 0,
    control_pk: community.controlPk,
    channels: [],
    relays: [RELAY],
    name: "Fleet",
    ...overrides,
  } as InviteBundle;
  const token = mintToken();
  const link = mintLinkSigner();
  const event = await buildBundleEvent(bundle, token, link.sk);
  const genesis = await genesisWrap(community, ownerSk);
  const invite = parseInviteLink(buildInviteUrl("https://armada.test", link.pk, token, [RELAY]))!;
  h.nostr = {
    relay: () => ({
      query: async (filters: NostrFilter[]) => answerWithGenesis(filters, genesis, [event]),
      event: async () => undefined,
    }),
  };
  return { invite, bundle };
}

beforeEach(() => {
  h.ops = [];
  h.graveAt = undefined;
  h.probes = 0;
  h.blocked = new Set();
  h.refreshes = 0;
});

describe("a join that names whose community it must be, or which", () => {
  it("joins the owner's own community", async () => {
    h.user = signer();
    const { invite, bundle } = await liveInvite();

    const { result } = renderHook(() => useCommunityActions(), { wrapper });
    await result.current.join({ invite, expected: { owner: bundle.owner.toUpperCase() } });
    expect(h.ops).toContain("list:add");
  });

  it("refuses anyone else's, recording nothing", async () => {
    h.user = signer();
    const { invite, bundle } = await liveInvite();
    const someoneElse = getPublicKey(generateSecretKey());

    const { result } = renderHook(() => useCommunityActions(), { wrapper });
    await expect(result.current.join({ invite, expected: { owner: someoneElse } })).rejects.toThrow(/someone else's community/);
    await expect(result.current.join({ invite, bundle, expected: { owner: someoneElse } })).rejects.toThrow(/someone else's community/);
    expect(h.ops).not.toContain("list:add");
  });

  it("checks the community the link leads to, not a bundle handed in claiming to be the owner's", async () => {
    h.user = signer();
    const { invite, bundle } = await liveInvite();
    const me = (h.user as { pubkey: string }).pubkey;

    const { result } = renderHook(() => useCommunityActions(), { wrapper });
    await expect(result.current.join({ invite, bundle: { ...bundle, owner: me }, expected: { owner: me } })).rejects.toThrow(/someone else's community/);
    expect(h.ops).not.toContain("list:add");
  });

  it("refuses another of the owner's communities when it names the one it must be", async () => {
    h.user = signer();
    const { invite, bundle } = await liveInvite();

    const { result } = renderHook(() => useCommunityActions(), { wrapper });
    const other = result.current.join({ invite, expected: { owner: bundle.owner, communityId: "ab".repeat(32) } });
    await expect(other).rejects.toBeInstanceOf(UnexpectedCommunityError);
    await expect(other).rejects.toThrow(/another of your communities/);
    expect(h.ops).not.toContain("list:add");
    await result.current.join({ invite, expected: { owner: bundle.owner, communityId: bundle.community_id.toUpperCase() } });
    expect(h.ops).toContain("list:add");
  });

  it("is a verdict, so a pending run drops it rather than retrying", () => {
    expect(isJoinRejected(new UnexpectedCommunityError("x"))).toBe(true);
  });
});

describe("a bundle whose keys don't hold together", () => {
  it("is refused before anything is recorded", async () => {
    h.user = signer();
    const { invite } = await liveInvite({ community_root: "zz".repeat(32) });

    const { result } = renderHook(() => useCommunityActions(), { wrapper });
    const joined = result.current.join({ invite });
    await expect(joined).rejects.toThrow();
    await joined.catch((e) => expect(isJoinRejected(e)).toBe(true));
    expect(h.ops).not.toContain("list:add");
  });
});
