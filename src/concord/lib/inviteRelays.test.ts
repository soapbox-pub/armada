import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  indexed: [] as unknown[],
  indexerAsks: 0,
  /** What each of the person's own relays serves without AUTH. */
  outbox: new Map<string, unknown[]>(),
  dialed: [] as string[],
}));
vi.mock("@/lib/indexerLookup", () => ({
  queryIndexers: async () => {
    h.indexerAsks += 1;
    return { events: h.indexed, answered: ["wss://indexer.example"], failed: [] };
  },
}));
vi.mock("@/lib/anonymousRelays", () => ({
  anonymousRelays: () => ({
    relay: (url: string) => ({
      query: async () => {
        h.dialed.push(url);
        return h.outbox.get(url) ?? [];
      },
    }),
    close: async () => undefined,
  }),
}));

import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";

import { inviteDeliveryRelays, inviteeInboxRelays, recipientInboxRelays } from "@/concord/lib/inviteRelays";
import { STOCK_RELAYS } from "@/concord/lib/invite";
import { normalizeRelayUrl } from "@/lib/platform";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

const norm = (u: string) => normalizeRelayUrl(u)!;

let evId = 0;
function ev(kind: number, tags: string[][], created_at: number): NostrEvent {
  return {
    id: (evId++).toString(16).padStart(64, "0"),
    kind,
    tags,
    content: "",
    created_at,
    pubkey: "aa".repeat(32),
    sig: "",
  } as NostrEvent;
}

/** A nostr stub that answers every query with a fixed event set. */
function nostrOf(events: NostrEvent[]) {
  return {
    query: async (_filters: NostrFilter[]) => events,
  };
}

/** A nostr stub whose query always fails (relays unreachable/timeout). */
function failingNostr() {
  return {
    query: async (_filters: NostrFilter[]): Promise<NostrEvent[]> => {
      throw new Error("relays unreachable");
    },
  };
}

const RECIPIENT = "bb".repeat(32);

describe("inviteDeliveryRelays — the stock interop floor (CORD-05 §6)", () => {
  it("falls back to the stock set when the member published no inbox", () => {
    expect(inviteDeliveryRelays([])).toEqual(STOCK_RELAYS);
  });

  it("uses the member's own inbox when they have one, never also the stock set", () => {
    const inbox = [norm("wss://my.inbox")];
    expect(inviteDeliveryRelays(inbox)).toEqual(inbox);
    expect(inviteDeliveryRelays(inbox)).not.toContain(STOCK_RELAYS[0]);
  });

  it("returns a fresh array, never the shared stock const (mutation-proof)", () => {
    const out = inviteDeliveryRelays([]);
    expect(out).toEqual(STOCK_RELAYS);
    expect(out).not.toBe(STOCK_RELAYS);
    out.push("wss://evil");
    expect(STOCK_RELAYS).not.toContain("wss://evil");
  });
});

describe("recipientInboxRelays", () => {
  it("returns [] when the member published neither a DM list nor NIP-65 reads", async () => {
    expect(await recipientInboxRelays(nostrOf([]), RECIPIENT)).toEqual([]);
  });

  it("returns null (undetermined, NOT empty) when the lookup itself fails", async () => {
    // The W1/W2 distinction: a failed fetch must not read as "no list", or a
    // send misdelivers to stock and a scan leaks its #p REQ there.
    expect(await recipientInboxRelays(failingNostr(), RECIPIENT)).toBeNull();
  });

  it("reads a kind-10050 DM relay list", async () => {
    const dm = ev(10050, [["relay", "wss://dm1.example"], ["relay", "wss://dm2.example"]], 100);
    expect(await recipientInboxRelays(nostrOf([dm]), RECIPIENT)).toEqual([
      norm("wss://dm1.example"),
      norm("wss://dm2.example"),
    ]);
  });

  it("prefers the DM list over NIP-65 when both exist", async () => {
    const dm = ev(10050, [["relay", "wss://dm.example"]], 100);
    const nip65 = ev(10002, [["r", "wss://read.example"]], 200);
    expect(await recipientInboxRelays(nostrOf([nip65, dm]), RECIPIENT)).toEqual([norm("wss://dm.example")]);
  });

  it("falls back to NIP-65 READ relays, excluding write-only entries", async () => {
    const nip65 = ev(
      10002,
      [
        ["r", "wss://read.example"],
        ["r", "wss://both.example"],
        ["r", "wss://write.example", "write"],
      ],
      200,
    );
    expect(await recipientInboxRelays(nostrOf([nip65]), RECIPIENT)).toEqual([
      "wss://read.example",
      "wss://both.example",
    ]);
  });

  it("takes the newest event of each kind", async () => {
    const older = ev(10050, [["relay", "wss://old.example"]], 100);
    const newer = ev(10050, [["relay", "wss://new.example"]], 300);
    expect(await recipientInboxRelays(nostrOf([older, newer]), RECIPIENT)).toEqual([norm("wss://new.example")]);
  });
});

describe("inviteeInboxRelays", () => {
  const sk = generateSecretKey();
  const invitee = getPublicKey(sk);
  const signed = (kind: number, tags: string[][], created_at = 100) =>
    finalizeEvent({ kind, tags, content: "", created_at }, sk);
  const list = signed(10002, [["r", "wss://theirs.example"]]);
  const inbox = signed(10050, [["relay", "wss://dm.example"]]);

  beforeEach(() => {
    h.indexed = [];
    h.indexerAsks = 0;
    h.outbox = new Map();
    h.dialed = [];
  });

  it("finds an inbox only the indexers hold, where our relays have nothing", async () => {
    h.indexed = [list, inbox];
    expect(await inviteeInboxRelays(nostrOf([]), invitee)).toEqual([norm("wss://dm.example")]);
    expect(h.dialed).toEqual([]);
  });

  it("finds an inbox published only to the person's own relays", async () => {
    h.indexed = [list];
    h.outbox.set(norm("wss://theirs.example"), [inbox]);
    expect(await inviteeInboxRelays(nostrOf([]), invitee)).toEqual([norm("wss://dm.example")]);
    expect(h.dialed).toEqual([norm("wss://theirs.example")]);
  });

  it("uses their NIP-65 read relays when they list no inbox anywhere", async () => {
    h.indexed = [list];
    expect(await inviteeInboxRelays(nostrOf([]), invitee)).toEqual(["wss://theirs.example"]);
  });

  it("works from the indexers when our relays fail, and is undetermined when both come up empty", async () => {
    expect(await inviteeInboxRelays(failingNostr(), invitee)).toBeNull();
    h.indexed = [inbox];
    expect(await inviteeInboxRelays(failingNostr(), invitee)).toEqual([norm("wss://dm.example")]);
  });

  it("leaves the plain lookup, which serves members in bulk, off the indexers", async () => {
    await recipientInboxRelays(nostrOf([]), invitee);
    expect(h.indexerAsks).toBe(0);
  });
});
