import { describe, expect, it } from "vitest";

import { mergeChannelTimeline } from "@/components/chat/channelTimeline";
import { parseGroupMetadata } from "@/lib/nip29";
import { channelTree, foldMembership, groupSupportsKind, membershipEntries, pendingJoinRequests, possibleParents, listedAsMember, membershipStatus, orderedChildIds } from "@/lib/nip29Channels";

import type { NostrRumor } from "@/lib/nostrRumor";

let n = 0;
const event = (kind: number, pubkey: string, created_at: number, tags: string[][], content = ""): NostrRumor =>
  ({ id: `e${String(n++).padStart(4, "0")}`, kind, pubkey, created_at, tags, content });
const group = (id: string, ...tags: string[][]) => parseGroupMetadata(event(39000, "relay", 1, [["d", id], ...tags]), "wss://r")!;
const shape = (groups: ReturnType<typeof group>[]) => channelTree(groups).map((r) => `${r.depth}:${r.group.id}`);

describe("channelTree", () => {
  it("nests subgroups in their parent's order, unlisted ones after", () => {
    expect(shape([
      group("a", ["parent", "top"]),
      group("b", ["parent", "top"]),
      group("c", ["parent", "top"]),
      group("deep", ["parent", "b"]),
      group("top", ["child", "b"], ["child", "a"]),
      group("other"),
    ])).toEqual(["0:top", "1:b", "2:deep", "1:a", "1:c", "0:other"]);
  });

  it("keeps channels whose parent is unknown, themselves or a cycle", () => {
    expect(shape([group("x", ["parent", "gone"]), group("me", ["parent", "me"]), group("p", ["parent", "q"]), group("q", ["parent", "p"])]))
      .toEqual(["0:x", "0:me", "0:p", "1:q"]);
  });

  it("offers no parent that is the channel or below it", () => {
    const groups = [group("top"), group("mid", ["parent", "top"]), group("low", ["parent", "mid"]), group("other")];
    expect(possibleParents(groups, "mid").map((g) => g.id)).toEqual(["top", "other"]);
  });
});

describe("orderedChildIds", () => {
  it("adds channels that name the parent but the relay never listed", () => {
    const top = group("top", ["child", "b"]);
    expect(orderedChildIds([group("a", ["parent", "top"]), group("b", ["parent", "top"]), top, group("other")], top)).toEqual(["b", "a"]);
  });

  it("keeps a listed channel it can't see, and drops one known to be elsewhere", () => {
    const top = group("top", ["child", "hidden"], ["child", "moved"], ["child", "a"]);
    expect(orderedChildIds([top, group("moved"), group("a", ["parent", "top"])], top)).toEqual(["hidden", "a"]);
  });
});

it("takes every kind unless the group lists some", () => {
  expect(groupSupportsKind(group("a"), 9)).toBe(true);
  expect(groupSupportsKind(group("a", ["supported_kinds", "11", "1111"]), 9)).toBe(false);
  expect(groupSupportsKind(group("a", ["supported_kinds"]), 11)).toBe(false);
});

describe("pendingJoinRequests", () => {
  const h = ["h", "room"];
  const none = () => false;

  it("lists each person's latest unanswered request", () => {
    const out = pendingJoinRequests([event(9021, "ana", 10, [h], "old"), event(9021, "ana", 20, [h], " please "), event(9021, "ben", 15, [h])], [], none);
    expect(out.map((r) => [r.pubkey, r.reason])).toEqual([["ana", "please"], ["ben", ""]]);
  });

  it("drops the answered, the withdrawn and existing members, but not a request made after a removal", () => {
    const requests = ["added", "removed", "withdrew", "member", "again"].map((who) => event(9021, who, 10, [h]));
    const changes = [
      event(9000, "admin", 11, [h, ["p", "added"]]),
      event(9001, "admin", 11, [h, ["p", "removed"]]),
      event(9022, "withdrew", 11, [h]),
      event(9001, "admin", 5, [h, ["p", "again"]]),
      event(9000, "admin", 12, [["h", "elsewhere"], ["p", "again"]]),
    ];
    expect(pendingJoinRequests(requests, changes, (_, pk) => pk === "member").map((r) => r.pubkey)).toEqual(["again"]);
  });
});

describe("membership notices", () => {
  const h = ["h", "room"];
  const read = (events: NostrRumor[]) => membershipEntries(events).map((e) => `${e.action}:${e.members}${e.role ? `=${e.role}` : ""}`);

  it("tells joining, leaving, removal and role changes apart", () => {
    expect(read([
      event(9000, "relay", 1, [h, ["p", "ana"]]),
      event(9000, "relay", 2, [h, ["p", "ana"]]),
      event(9000, "admin", 3, [h, ["p", "ana", "moderator"]]),
      event(9001, "relay", 5, [h, ["p", "ana"]]),
      event(9022, "ana", 5, [h]),
      event(9000, "relay", 6, [h, ["p", "ana"]]),
      event(9001, "admin", 7, [h, ["p", "ana"]]),
    ])).toEqual(["joined:ana", "role:ana=moderator", "left:ana", "joined:ana", "removed:ana"]);
  });

  it("folds neighbours, and not across a message", () => {
    const entries = membershipEntries(["a", "b", "c"].map((who, i) => event(9000, "relay", 100 + i * 10, [h, ["p", who]])));
    const folded = (chat: NostrRumor[]) => foldMembership(mergeChannelTimeline(chat, [], entries))
      .map((e) => (e.type === "membership" ? e.members.join("") : e.type));
    expect(folded([event(9, "x", 50, [h])])).toEqual(["chat", "abc"]);
    expect(folded([event(9, "x", 115, [h])])).toEqual(["ab", "chat", "c"]);
  });
});

describe("membershipStatus", () => {
  const ME = "a".repeat(64);
  const at = (kind: number, created_at: number, pubkey = "f".repeat(64)) =>
    ({ id: `${kind}-${created_at}`, kind, created_at, pubkey, content: "", tags: [["h", "g"], ["p", ME]] });

  it("takes the relay's latest word, and an unanswered request after it", () => {
    expect(membershipStatus([at(9001, 1), at(9000, 2), at(9021, 1, ME)], ME)).toBe("member");
    expect(membershipStatus([at(9000, 1), at(9001, 2)], ME)).toBe("removed");
    expect(membershipStatus([at(9001, 2), at(9021, 3, ME)], ME)).toBe("pending");
    expect(membershipStatus([at(9021, 3)], ME)).toBe("unknown");
    expect(membershipStatus([at(9000, 1), at(9022, 2, ME)], ME)).toBe("removed");
    expect(membershipStatus([at(39000, 1)], ME)).toBe("none");
  });

  it("trusts the account's own list until the relay says otherwise", () => {
    expect(listedAsMember(undefined, true)).toBe(true);
    expect(listedAsMember("unknown", true)).toBe(true);
    expect(listedAsMember("pending", true)).toBe(false);
    expect(listedAsMember("none", true)).toBe(false);
    expect(listedAsMember("none", false)).toBe(true);
    expect(listedAsMember("removed", false)).toBe(false);
  });
});

it("reads groups_relay's log: roles repeated on every join, and no 9001 for a leave", () => {
  const [ADA, BOB] = ["a".repeat(64), "b".repeat(64)];
  const put = (created_at: number, pubkey: string, role: string) =>
    ({ id: `${created_at}${pubkey}`, kind: 9000, created_at, pubkey: "f".repeat(64), content: "", tags: [["h", "g"], ["p", pubkey, role]] });
  const entries = membershipEntries([
    put(1, ADA, "admin"),
    put(2, ADA, "admin"),
    put(2, BOB, "member"),
    { id: "bye", kind: 9022, created_at: 3, pubkey: BOB, content: "", tags: [["h", "g"]] },
  ]);
  expect(entries.map((e) => [e.action, e.members[0], e.role])).toEqual([
    ["role", ADA, "admin"],
    ["joined", BOB, undefined],
    ["left", BOB, undefined],
  ]);
});
