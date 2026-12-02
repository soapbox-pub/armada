import { describe, expect, it, vi } from "vitest";

import { heldCommunity, TestCommunity } from "@/test/concordEditions";

const banned = new Set<string>();
vi.mock("@/concord/lib/control", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/control")>()),
  openControlWraps: () => [],
  foldControlState: () => ({ banned }),
}));

import { assertNotBanned } from "./useCommunityActions";

describe("assertNotBanned", () => {
  it("reads the Control Plane once for repeated checks of one member, but not for another", async () => {
    const community = heldCommunity(new TestCommunity());
    let reads = 0;
    const nostr = {
      relay: () => ({
        query: async () => {
          reads++;
          return [{ id: "a".repeat(64), kind: 1059, pubkey: "b".repeat(64), content: "", tags: [], created_at: 1, sig: "" }];
        },
      }),
    } as never;
    const me = "c".repeat(64);
    await assertNotBanned(nostr, community, me);
    const once = reads;
    expect(once).toBeGreaterThan(0);
    await assertNotBanned(nostr, community, me);
    expect(reads).toBe(once);
    await assertNotBanned(nostr, community, "d".repeat(64));
    expect(reads).toBe(once * 2);
  });

  it("never remembers a failing check", async () => {
    const community = heldCommunity(new TestCommunity());
    const nostr = { relay: () => ({ query: async () => [{ id: "a".repeat(64) }] }) } as never;
    const me = "e".repeat(64);
    banned.add(me);
    await expect(assertNotBanned(nostr, community, me)).rejects.toThrow();
    await expect(assertNotBanned(nostr, community, me)).rejects.toThrow();
    banned.delete(me);
  });
});
