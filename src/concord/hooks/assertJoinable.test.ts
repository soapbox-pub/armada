import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { describe, expect, it, vi } from "vitest";

import type { ParsedEdition } from "@/concord/lib/edition";
import { heldCommunity, hexKey, TestCommunity } from "@/test/concordEditions";

const banned = new Set<string>();
/** What each wrap opens to under the bundle's keys, by wrap id: the plane a test lays out. */
const opens = new Map<string, ParsedEdition>();
vi.mock("@/concord/lib/control", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/control")>()),
  openControlWrapsFresh: (wraps: NostrEvent[]) => wraps.flatMap((w) => opens.get(w.id) ?? []),
  foldControlState: () => ({ banned }),
}));

import { assertJoinable, BannedFromCommunityError, ControlUnreadableError, ForgedInviteError } from "./useCommunityActions";

let wraps = 0;
/** A wrap dated `createdAt` that opens to `edition`. */
function wrap(createdAt: number, edition: ParsedEdition): NostrEvent {
  const id = (++wraps).toString(16).padStart(64, "0");
  opens.set(id, edition);
  return { id, kind: 1059, pubkey: "b".repeat(64), content: "", tags: [], created_at: createdAt, sig: "" };
}

/** One relay serving `events` as relays do, newest first, `until` inclusive, at most `limit`; it fails from page `failAt` on. */
function relayOf(events: NostrEvent[], failAt = Infinity) {
  const sorted = [...events].sort((a, b) => b.created_at - a.created_at);
  let reads = 0;
  const nostr = {
    relay: () => ({
      query: async ([f]: NostrFilter[]) => {
        if (++reads >= failAt) throw new Error("closed");
        // As a relay serves the plane: authored by the stream address asked for.
        return sorted
          .filter((e) => f.until === undefined || e.created_at <= f.until)
          .slice(0, f.limit ?? sorted.length)
          .map((e) => ({ ...e, pubkey: f.authors?.[0] ?? e.pubkey }));
      },
    }),
  } as never;
  return { nostr, reads: () => reads };
}

const genesis = (c: TestCommunity, author = c.owner) => c.edition({ vsk: "0", eid: c.id, author, content: { name: "t" } });
const filler = (c: TestCommunity, n: number) => Array.from({ length: n }, (_, i) => wrap(10_000 - i, c.role(hexKey(), "a", 0n, { author: hexKey() })));

describe("assertJoinable", () => {
  it("reads the Control Plane once for repeated checks of one member, but again for another, or another root", async () => {
    const c = new TestCommunity();
    const community = heldCommunity(c);
    const { nostr, reads } = relayOf([wrap(100, genesis(c))]);
    const me = hexKey();
    await assertJoinable(nostr, community, me);
    const once = reads();
    expect(once).toBeGreaterThan(0);
    await assertJoinable(nostr, community, me);
    expect(reads()).toBe(once);
    await assertJoinable(nostr, community, hexKey());
    expect(reads()).toBe(once * 2);
    await assertJoinable(nostr, heldCommunity(c), me);
    expect(reads(), "the same identity under another root is another plane").toBe(once * 3);
  });

  it("never remembers a failing check", async () => {
    const c = new TestCommunity();
    const { nostr } = relayOf([wrap(100, genesis(c))]);
    const me = hexKey();
    banned.add(me);
    await expect(assertJoinable(nostr, heldCommunity(c), me)).rejects.toThrow(BannedFromCommunityError);
    await expect(assertJoinable(nostr, heldCommunity(c), me)).rejects.toThrow(BannedFromCommunityError);
    banned.delete(me);
  });

  it("pages back to the owner's genesis past a relay's first page", async () => {
    const c = new TestCommunity();
    const { nostr, reads } = relayOf([wrap(1, genesis(c)), ...filler(c, 700)]);
    await assertJoinable(nostr, heldCommunity(c), hexKey());
    expect(reads()).toBeGreaterThan(1);
  });

  it("refuses a root the owner's genesis doesn't open under (CORD-05 §1)", async () => {
    const c = new TestCommunity();
    // An ex-member pairs the real identity with a root of their own, and signs metadata there.
    const { nostr } = relayOf([wrap(100, genesis(c, hexKey())), ...filler(c, 3)]);
    await expect(assertJoinable(nostr, heldCommunity(c), hexKey())).rejects.toThrow(ForgedInviteError);
  });

  it("stops reading once the root is anchored, the relay having served its newest page", async () => {
    const c = new TestCommunity();
    // An owner's later edition of the details (as Verify invites signs) anchors as the genesis does.
    const { nostr, reads } = relayOf([wrap(20_000, genesis(c)), ...filler(c, 1_200)]);
    await assertJoinable(nostr, heldCommunity(c), hexKey());
    expect(reads()).toBe(1);
  });

  it("asks a catch-up only the ban, of each relay's newest page", async () => {
    const c = new TestCommunity();
    // No anchor anywhere in the newest page: a catch-up's root is the one already held.
    const { nostr, reads } = relayOf([wrap(1, genesis(c)), ...filler(c, 700)]);
    await assertJoinable(nostr, heldCommunity(c), hexKey(), { checkRoot: false });
    expect(reads()).toBe(1);
    const me = hexKey();
    banned.add(me);
    await expect(assertJoinable(nostr, heldCommunity(c), me, { checkRoot: false })).rejects.toThrow(BannedFromCommunityError);
    banned.delete(me);
  });

  it("waits on a plane it couldn't read whole rather than calling it forged", async () => {
    const c = new TestCommunity();
    await expect(assertJoinable(relayOf([]).nostr, heldCommunity(c), hexKey())).rejects.toThrow(ControlUnreadableError);
    // The first page came back without the genesis, and the next was refused.
    const short = relayOf([wrap(1, genesis(c)), ...filler(c, 700)], 2);
    await expect(assertJoinable(short.nostr, heldCommunity(c), hexKey())).rejects.toThrow(ControlUnreadableError);
  });
});
