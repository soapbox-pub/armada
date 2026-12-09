import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { describe, expect, it, vi } from "vitest";

import {
  confirmedWithoutInbox,
  discoverDmRelaysFor,
  KIND_DM_RELAYS,
  readPeerInboxAnonymously,
} from "@/hooks/useDmRelayList";
import { KIND_RELAY_LIST } from "@/lib/nip65";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

const peerSk = generateSecretKey();
const peer = getPublicKey(peerSk);

function signedEvent(
  kind: number,
  tags: string[][],
  createdAt: number,
): NostrEvent {
  return finalizeEvent({ kind, content: "", tags, created_at: createdAt }, peerSk);
}

describe("NIP-17 DM relay discovery", () => {
  it("reads a peer inbox from an explicit discovery relay", async () => {
    const inbox = signedEvent(
      KIND_DM_RELAYS,
      [["relay", "WSS://INBOX.EXAMPLE/"]],
      1_000,
    );
    const nostr = {
      relay: () => ({ query: async () => [inbox] }),
    };

    await expect(discoverDmRelaysFor(
      nostr,
      peer,
      ["wss://discovery.example"],
      new AbortController().signal,
      { followPeerRelays: false },
    )).resolves.toEqual({ relays: ["wss://inbox.example"], confirmed: true });
  });

  it("follows the peer's NIP-65 write relays to find kind 10050", async () => {
    const relayList = signedEvent(
      KIND_RELAY_LIST,
      [
        ["r", "wss://read.example", "read"],
        ["r", "wss://private.example", "write"],
      ],
      2_000,
    );
    const inbox = signedEvent(
      KIND_DM_RELAYS,
      [["relay", "wss://dm.example"]],
      2_001,
    );
    const query = vi.fn(async (url: string, filters: NostrFilter[]) => {
      if (url === "wss://discovery.example") return [relayList];
      if (url === "wss://private.example" && filters[0]?.kinds?.includes(KIND_DM_RELAYS)) {
        return [inbox];
      }
      return [] as NostrEvent[];
    });
    const nostr = {
      relay: (url: string) => ({
        query: (filters: NostrFilter[]) => query(url, filters),
      }),
    };

    await expect(discoverDmRelaysFor(
      nostr,
      peer,
      ["wss://discovery.example"],
      new AbortController().signal,
      { followPeerRelays: true },
    )).resolves.toEqual({ relays: ["wss://dm.example"], confirmed: true });
    expect(query).toHaveBeenCalledWith(
      "wss://private.example",
      [{ kinds: [KIND_DM_RELAYS], authors: [peer], limit: 1 }],
    );
    expect(query.mock.calls.some(([url]) => url === "wss://read.example")).toBe(false);
  });

  it("never dials a peer-named relay when following is not permitted", async () => {
    const relayList = signedEvent(
      KIND_RELAY_LIST,
      [["r", "wss://private.example", "write"]],
      2_000,
    );
    const query = vi.fn(async (url: string) => (
      url === "wss://discovery.example" ? [relayList] : [] as NostrEvent[]
    ));
    const nostr = {
      relay: (url: string) => ({ query: () => query(url) }),
    };

    // No inbox is found, and — the point of the case — the viewer's client
    // never opens a socket to the relay the PEER named.
    const found = await discoverDmRelaysFor(
      nostr,
      peer,
      ["wss://discovery.example"],
      new AbortController().signal,
      { followPeerRelays: false },
    );
    expect(query.mock.calls.some(([url]) => url === "wss://private.example")).toBe(false);
    // Nor is that "no inbox": the list may be on the relay not asked.
    expect(found).toEqual({
      relays: [],
      confirmed: true,
      unasked: ["wss://private.example"],
      fallback: ["wss://private.example"],
    });
    expect(confirmedWithoutInbox(found)).toBe(false);
  });

  it("finds a stranger's inbox that lives only on their own relays when a send reads them", async () => {
    // A 10050 published only to the peer's outbox relays, as relay.tools users' are: the
    // indexers the viewer reads carry their 10002 and nothing else.
    const relayList = signedEvent(KIND_RELAY_LIST, [["r", "wss://outbox.example"]], 6_000);
    const inbox = signedEvent(KIND_DM_RELAYS, [["relay", "wss://auth.inbox.example"]], 5_000);
    const viewerRelays = {
      relay: (url: string) => ({
        query: async () => (url === "wss://indexer.example" ? [relayList] : [] as NostrEvent[]),
      }),
    };
    const found = await discoverDmRelaysFor(
      viewerRelays,
      peer,
      ["wss://indexer.example"],
      new AbortController().signal,
      { followPeerRelays: false },
    );
    expect(confirmedWithoutInbox(found)).toBe(false);

    const anonymous = vi.fn((url: string) => ({
      query: async () => (url === "wss://outbox.example" ? [inbox] : [] as NostrEvent[]),
    }));
    await expect(readPeerInboxAnonymously({ relay: anonymous }, peer, found, new AbortController().signal))
      .resolves.toEqual({ relays: ["wss://auth.inbox.example"], confirmed: true });
    expect(anonymous.mock.calls.map(([url]) => url)).toEqual(["wss://outbox.example"]);
  });

  it("leaves a stranger's inbox unconfirmed when their relay wants AUTH to serve it", async () => {
    const found = { relays: [], confirmed: true, unasked: ["wss://outbox.example"] };
    const anonymous = {
      relay: () => ({
        query: async (): Promise<NostrEvent[]> => {
          throw new Error("auth-required: you must auth");
        },
      }),
    };
    const read = await readPeerInboxAnonymously(anonymous, peer, found, new AbortController().signal);
    expect(read).toEqual({ relays: [], confirmed: false });
    expect(confirmedWithoutInbox(read)).toBe(false);
  });

  it("confirms no inbox once a stranger's own relays answered without one", async () => {
    const found = { relays: [], confirmed: true, unasked: ["wss://outbox.example"] };
    const anonymous = { relay: () => ({ query: async () => [] as NostrEvent[] }) };
    const read = await readPeerInboxAnonymously(anonymous, peer, found, new AbortController().signal);
    expect(confirmedWithoutInbox(read)).toBe(true);
  });

  it("honors a newer empty inbox list found on the peer's relays", async () => {
    const oldInbox = signedEvent(
      KIND_DM_RELAYS,
      [["relay", "wss://old.example"]],
      3_000,
    );
    const relayList = signedEvent(
      KIND_RELAY_LIST,
      [["r", "wss://private.example", "write"]],
      3_001,
    );
    const clearedInbox = signedEvent(KIND_DM_RELAYS, [], 3_002);
    const nostr = {
      relay: (url: string) => ({
        query: async () => url === "wss://private.example"
          ? [clearedInbox]
          : [oldInbox, relayList],
      }),
    };

    await expect(discoverDmRelaysFor(
      nostr,
      peer,
      ["wss://discovery.example"],
      new AbortController().signal,
      { followPeerRelays: true },
    )).resolves.toEqual({ relays: [], confirmed: true });
  });

  it("doesn't take a relay that never answered as proof the peer has no inbox", async () => {
    // The list may be on the relay that timed out; a send reads "none" as "deliver only to
    // our own relays", so an unconfirmed "none" is asked again soon rather than kept.
    const nostr = {
      relay: (url: string) => ({
        query: async () => {
          if (url === "wss://slow.example") throw new DOMException("signal timed out", "TimeoutError");
          return [] as NostrEvent[];
        },
      }),
    };

    await expect(discoverDmRelaysFor(
      nostr,
      peer,
      ["wss://discovery.example", "wss://slow.example"],
      new AbortController().signal,
      { followPeerRelays: false },
    )).resolves.toEqual({ relays: [], confirmed: false });
  });

  it("doesn't confirm a missing inbox while a peer-named relay hasn't answered", async () => {
    const relayList = signedEvent(
      KIND_RELAY_LIST,
      [["r", "wss://private.example", "write"]],
      4_000,
    );
    const nostr = {
      relay: (url: string) => ({
        query: async () => {
          if (url === "wss://private.example") throw new Error("Relay closed the subscription before EOSE");
          return [relayList];
        },
      }),
    };

    await expect(discoverDmRelaysFor(
      nostr,
      peer,
      ["wss://discovery.example"],
      new AbortController().signal,
      { followPeerRelays: true },
    )).resolves.toEqual({ relays: [], confirmed: false, fallback: ["wss://private.example"] });
  });

  it("takes a list found on one relay as the answer whatever another did", async () => {
    const inbox = signedEvent(KIND_DM_RELAYS, [["relay", "wss://dm.example"]], 5_000);
    const nostr = {
      relay: (url: string) => ({
        query: async () => {
          if (url === "wss://slow.example") throw new DOMException("signal timed out", "TimeoutError");
          return [inbox];
        },
      }),
    };

    await expect(discoverDmRelaysFor(
      nostr,
      peer,
      ["wss://discovery.example", "wss://slow.example"],
      new AbortController().signal,
      { followPeerRelays: false },
    )).resolves.toEqual({ relays: ["wss://dm.example"], confirmed: true });
  });

  it("finds someone from another app through the indexers when our relays hold nothing of theirs", async () => {
    const relayList = signedEvent(KIND_RELAY_LIST, [["r", "wss://theirs.example"]], 7_000);
    const inbox = signedEvent(KIND_DM_RELAYS, [["relay", "wss://dm.example"]], 7_000);
    const ours = { relay: () => ({ query: async () => [] as NostrEvent[] }) };
    const discover = (events: NostrEvent[]) => discoverDmRelaysFor(
      ours, peer, ["wss://ours.example"], new AbortController().signal,
      { followPeerRelays: false, indexers: async () => ({ events, answered: ["wss://indexer.example"], failed: [] }) },
    );

    await expect(discover([relayList, inbox])).resolves.toEqual({ relays: ["wss://dm.example"], confirmed: true });
    // Without a 10050, the relay list says where else to look and where they read.
    await expect(discover([relayList])).resolves.toEqual({
      relays: [], confirmed: true, unasked: ["wss://theirs.example"], fallback: ["wss://theirs.example"],
    });
  });

  it("doesn't confirm a missing inbox when no indexer answered and no relay list was found", async () => {
    const ours = { relay: () => ({ query: async () => [] as NostrEvent[] }) };
    const found = await discoverDmRelaysFor(
      ours, peer, ["wss://ours.example"], new AbortController().signal,
      { followPeerRelays: false, indexers: async () => ({ events: [], answered: [], failed: ["wss://indexer.example"] }) },
    );
    expect(found).toEqual({ relays: [], confirmed: false });
  });
});
