import { describe, expect, it } from "vitest";

import { mergeChannelTimeline } from "@/components/chat/channelTimeline";
import { parseGroupMetadata } from "@/lib/nip29";
import { channelTree, foldMembership, groupSupportsKind, membershipEntries, pendingJoinRequests, possibleParents } from "@/lib/nip29Channels";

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
