/**
 * The community list saved by an earlier session (the folded copy) against a
 * boot's first relay read, in each order they can land. Neither may undo the
 * other: an unreadable read keeps the saved list on the rail, and a read that
 * lands first isn't replaced by the saved copy loading after it. And whenever
 * the signer didn't open it, the rail says the saved list may be out of date,
 * since no change to it can be saved until it does.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getConversationKey, decrypt as nip44Decrypt, encrypt as nip44Encrypt } from "nostr-tools/nip44";
import { matchFilters, type Filter } from "nostr-tools/filter";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { EventTemplate, NostrEvent } from "nostr-tools/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NUser } from "@nostrify/react/login";
import type { ListData } from "@/concord/hooks/useCommunityList";

interface Gate {
  promise: Promise<void>;
  open: () => void;
}

function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

const h = vi.hoisted(() => ({
  relays: new Map<string, unknown>(),
  user: undefined as unknown,
  /** The list an earlier session saved on disk. */
  saved: undefined as unknown,
  /** When the boot's load of the saved list finishes. */
  bootRead: Promise.resolve() as Promise<void>,
  /** When the list query's first step (the event store) finishes. */
  storeRead: Promise.resolve() as Promise<void>,
  /** Runs as the list's relay read starts, once the read has taken its `prev`. */
  beforeListRead: undefined as undefined | (() => Promise<void>),
  listReads: 0,
}));

class FakeRelay {
  stored: NostrEvent[] = [];

  async query(filters: Filter[]): Promise<NostrEvent[]> {
    const listRead = filters.some((filter) => filter.kinds?.includes(33302));
    if (listRead && h.beforeListRead) {
      const hook = h.beforeListRead;
      h.beforeListRead = undefined;
      await hook();
    }
    if (listRead) h.listReads++;
    return this.stored.filter((ev) => matchFilters(filters, ev));
  }

  async event(ev: NostrEvent): Promise<void> {
    if (!this.stored.some((e) => e.id === ev.id)) this.stored.push(ev);
  }
}

function relayAt(url: string): FakeRelay {
  let relay = h.relays.get(url) as FakeRelay | undefined;
  if (!relay) {
    relay = new FakeRelay();
    h.relays.set(url, relay);
  }
  return relay;
}

const pool = {
  relay: (url: string) => relayAt(url),
  group: (urls: string[]) => ({
    query: async (filters: Filter[]) => (await Promise.all(urls.map((u) => relayAt(u).query(filters)))).flat(),
    event: async (ev: NostrEvent) => {
      await Promise.any(urls.map((u) => relayAt(u).event(ev)));
    },
  }),
  query: async (filters: Filter[]) =>
    (await Promise.all([...h.relays.values()].map((r) => (r as FakeRelay).query(filters)))).flat(),
  event: async (ev: NostrEvent) => {
    await Promise.any([...h.relays.values()].map((r) => (r as FakeRelay).event(ev)));
  },
};

const isListKey = (key: string) => key.startsWith("concord2-list:");

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: pool }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: h.user }) }));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: { appRelays: [SELF_RELAY], communityRelays: [] } }),
}));
vi.mock("@/contexts/AppContext", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  selfStateRelays: () => [SELF_RELAY],
}));
vi.mock("@/hooks/useEventStore", () => {
  // One value, as the provider's context is: a new one per render would re-run the boot effect.
  const store = Promise.resolve({
    query: async () => {
      await h.storeRead;
      return [];
    },
    event: async () => undefined,
  });
  return { useEventStore: () => store };
});
vi.mock("@/lib/foldedCache", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The boot's plaintext-first load.
  readFoldedShared: async (key: string) => {
    if (!isListKey(key)) return undefined;
    await h.bootRead;
    return h.saved;
  },
  // The read's own lookups.
  readFolded: async (key: string) => (isListKey(key) ? h.saved : undefined),
  writeFolded: async () => undefined,
}));

const SELF_RELAY = "wss://relay.ditto.pub";
const OWNER = getPublicKey(generateSecretKey());
const NOTICE = { name: "Your communities couldn't be decrypted" };
const STALE = { name: "Your communities may be out of date" };

let SK = generateSecretKey();
let PUBKEY = getPublicKey(SK);

/**
 * The account, through a signer that decrypts, fails (`false`), or answers as
 * Din's window.nostr does: a "no" is a NotAllowedError until `allow` is set.
 */
function account(decrypts: boolean | { allow: boolean }): NUser {
  const sk = SK;
  const pubkey = PUBKEY;
  return {
    pubkey,
    method: "extension",
    signer: {
      getPublicKey: async () => pubkey,
      signEvent: async (t: EventTemplate) => finalizeEvent(t, sk),
      nip44: {
        encrypt: async (pk: string, plaintext: string) => nip44Encrypt(plaintext, getConversationKey(sk, pk)),
        decrypt: async (pk: string, ciphertext: string) => {
          if (decrypts === false) throw new Error("decrypt failed");
          if (decrypts !== true && !decrypts.allow) {
            throw new DOMException("User rejected the request", "NotAllowedError");
          }
          return nip44Decrypt(ciphertext, getConversationKey(sk, pk));
        },
      },
    },
  } as unknown as NUser;
}

async function communities(count: number) {
  const { mintCommunity } = await import("@/concord/lib/community");
  const { toJoinMaterial } = await import("@/concord/lib/communityList");
  return Array.from({ length: count }, (_, i) => {
    const { community } = mintCommunity(`Community ${i}`, OWNER, ["wss://relay.dreamith.to"]);
    const jm = toJoinMaterial(community, { relays: community.relays });
    return { community_id: jm.community_id, seed: jm, current: jm, added_at: Date.now() - 60_000 };
  });
}

type Entry = Awaited<ReturnType<typeof communities>>[number];

async function onRelay(entries: Entry[]) {
  const { fragment, serializeFragList } = await import("@/concord/lib/listFrag");
  const [frag] = fragment({ entries, tombstones: [] } as never);
  relayAt(SELF_RELAY).stored.push(finalizeEvent({
    kind: 33302,
    content: nip44Encrypt(serializeFragList(frag!), getConversationKey(SK, PUBKEY)),
    tags: [["d", "0"]],
    created_at: Math.floor(Date.now() / 1000) - 60,
  }, SK));
}

function onDisk(entries: Entry[]) {
  h.saved = { event: null, list: { entries, tombstones: [] } };
}

/** The rail: the notice, and the live communities by id. */
async function renderRail() {
  const { CommunityListLocked } = await import("@/concord/components/CommunityListLocked");
  const { listQueryKey, useLiveCommunities } = await import("@/concord/hooks/useCommunityList");
  function Rail() {
    const live = useLiveCommunities();
    return <ul>{live.map((entry) => <li key={entry.community_id}>{entry.community_id}</li>)}</ul>;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CommunityListLocked />
      <Rail />
    </QueryClientProvider>,
  );
  const key = listQueryKey(PUBKEY);
  return {
    listData: () => client.getQueryData<ListData>(key),
    /** Once the list's relay read has come back and the query has settled. */
    settled: async () => {
      await waitFor(() => expect(h.listReads).toBeGreaterThan(0));
      await waitFor(() => expect(client.getQueryState(key)?.fetchStatus).toBe("idle"));
    },
  };
}

function rail() {
  return {
    ids: screen.queryAllByRole("listitem").map((item) => item.textContent ?? "").sort(),
    notice: screen.queryByRole("button", NOTICE) !== null,
    stale: screen.queryByRole("button", STALE) !== null,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function railShows(id: string): Promise<boolean> {
  for (let i = 0; i < 400; i++) {
    if (rail().ids.includes(id)) return true;
    await sleep(5);
  }
  return false;
}

beforeEach(() => {
  SK = generateSecretKey();
  PUBKEY = getPublicKey(SK);
  h.relays.clear();
  h.saved = undefined;
  h.bootRead = Promise.resolve();
  h.storeRead = Promise.resolve();
  h.beforeListRead = undefined;
  h.listReads = 0;
  h.user = account(false);
});

afterEach(() => {
  vi.resetModules();
});

describe("the saved community list against a boot's first read", { timeout: 30_000 }, () => {
  it("loaded before a read that can't decrypt, it stays on the rail, marked out of date", async () => {
    const [a] = await communities(1);
    await onRelay([a!]);
    onDisk([a!]);
    const store = gate();
    h.storeRead = store.promise;
    const { settled } = await renderRail();

    expect(await railShows(a!.community_id)).toBe(true);
    store.open();
    await settled();

    expect(rail()).toEqual({ ids: [a!.community_id], notice: false, stale: true });
  });

  it("loaded while a read that can't decrypt is out, it stays on the rail, marked out of date", async () => {
    const [a] = await communities(1);
    await onRelay([a!]);
    onDisk([a!]);
    const boot = gate();
    h.bootRead = boot.promise;
    let shownDuringRead = false;
    h.beforeListRead = async () => {
      boot.open();
      shownDuringRead = await railShows(a!.community_id);
    };
    const { settled } = await renderRail();
    await settled();

    expect(shownDuringRead).toBe(true);
    expect(rail()).toEqual({ ids: [a!.community_id], notice: false, stale: true });
  });

  it("not loaded yet when a read that can't decrypt returns, the read shows it, and its late load undoes nothing", async () => {
    const [a] = await communities(1);
    await onRelay([a!]);
    onDisk([a!]);
    const boot = gate();
    h.bootRead = boot.promise;
    const { listData, settled } = await renderRail();
    await settled();

    expect(rail()).toEqual({ ids: [a!.community_id], notice: false, stale: true });
    expect(listData()?.repairPending).toBe(true);

    boot.open();
    await sleep(50);
    // Still the read's data, still retrying.
    expect(listData()?.repairPending).toBe(true);
  });

  it("loading after a read that decrypted, it doesn't replace the newer list", async () => {
    const [a, b] = await communities(2);
    await onRelay([a!, b!]);
    onDisk([a!]);
    h.user = account(true);
    const boot = gate();
    h.bootRead = boot.promise;
    const { settled } = await renderRail();
    await settled();
    const both = [a!.community_id, b!.community_id].sort();
    expect(rail()).toEqual({ ids: both, notice: false, stale: false });

    boot.open();
    await sleep(50);

    expect(rail()).toEqual({ ids: both, notice: false, stale: false });
  });
});

describe("the saved list on the rail after the signer says no", { timeout: 30_000 }, () => {
  it("stays, and the rail says it may be out of date", async () => {
    const [a] = await communities(1);
    await onRelay([a!]);
    onDisk([a!]);
    h.user = account({ allow: false });
    const { listData, settled } = await renderRail();
    await settled();

    expect(rail()).toEqual({ ids: [a!.community_id], notice: false, stale: true });
    // No retries on a timer: each would put the question to the user again.
    expect(listData()?.refused).toBe(true);
  });

  it("Try again opens the list from the click, and the notice goes once it has", async () => {
    const [a] = await communities(1);
    await onRelay([a!]);
    onDisk([a!]);
    const answers = { allow: false };
    h.user = account(answers);
    const { listData, settled } = await renderRail();
    await settled();

    fireEvent.click(await screen.findByRole("button", STALE));
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    answers.allow = true;
    fireEvent.click(tryAgain);

    await waitFor(() => expect(rail()).toEqual({ ids: [a!.community_id], notice: false, stale: false }));
    expect(listData()?.refused).toBeUndefined();
  });
});
