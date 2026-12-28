import { nip19 } from "nostr-tools";
import { describe, expect, it } from "vitest";

import {
  buildNip29CommentTags,
  buildNip29ThreadReplyTags,
  buildNip29ThreadTags,
  isGeneralComment,
  isNip29ThreadOnly,
  isThreadAnnouncement,
  nip29AddressedTo,
  nip29Body,
  nip29CommentParentOf,
  nip29NotificationText,
  nip29SearchText,
  nip29ThreadRootOf,
  nip29ThreadTitle,
  withNip29CommentPointer,
} from "@/lib/nip29Threads";

const ROOT = "a".repeat(64);
const PARENT = "b".repeat(64);
const AUTHOR = "c".repeat(64);
const RELAY = "wss://groups.example";

const chat = (...tags: string[][]) => ({ kind: 9, tags: [["h", "g"], ...tags] });

describe("nip29ThreadRootOf", () => {
  it("roots a Buzz-style kind 9 at its marked tags", () => {
    expect(nip29ThreadRootOf(chat(["e", ROOT, "", "reply"]))).toBe(ROOT);
    expect(nip29ThreadRootOf(chat(["e", ROOT, "", "root"], ["e", PARENT, "", "reply"]))).toBe(ROOT);
  });

  it("reads a legacy kind-1111 comment's uppercase E", () => {
    expect(nip29ThreadRootOf({ kind: 1111, tags: [["h", "g"], ["E", ROOT, "", AUTHOR], ["e", ROOT]] })).toBe(ROOT);
  });

  it("leaves NIP-C7 quote replies and unmarked e tags on the timeline", () => {
    expect(nip29ThreadRootOf(chat(["q", ROOT, RELAY, AUTHOR]))).toBeUndefined();
    expect(nip29ThreadRootOf(chat(["e", ROOT]))).toBeUndefined();
    expect(nip29ThreadRootOf(chat(["e", ROOT, "", "root"]))).toBeUndefined();
    expect(nip29ThreadRootOf(chat(["e", "", "", "reply"]))).toBeUndefined();
  });
});

describe("isNip29ThreadOnly", () => {
  it("keeps a broadcast reply on the timeline", () => {
    expect(isNip29ThreadOnly(chat(["e", ROOT, "", "reply"]))).toBe(true);
    expect(isNip29ThreadOnly(chat(["e", ROOT, "", "reply"], ["broadcast", "1"]))).toBe(false);
    expect(isNip29ThreadOnly(chat())).toBe(false);
  });
});

describe("buildNip29ThreadReplyTags", () => {
  it("is Buzz's direct reply shape plus a NIP-C7 quote", () => {
    const root = { id: ROOT, kind: 9, pubkey: AUTHOR, tags: [["h", "g"]] };
    expect(buildNip29ThreadReplyTags(root, "g", RELAY)).toEqual([
      ["h", "g"],
      ["e", ROOT, "", "reply"],
      ["q", ROOT, RELAY, AUTHOR],
      ["p", AUTHOR],
    ]);
  });

  it("round-trips: what it builds is read back as a reply in that thread", () => {
    const root = { id: ROOT, kind: 9, pubkey: AUTHOR, tags: [["h", "g"]] };
    const reply = { kind: 9, tags: buildNip29ThreadReplyTags(root, "g", RELAY) };
    expect(nip29ThreadRootOf(reply)).toBe(ROOT);
    expect(isNip29ThreadOnly(reply)).toBe(true);
  });

  it("hands on the root of a root that is itself a broadcast reply", () => {
    const root = { id: PARENT, kind: 9, pubkey: AUTHOR, tags: [["h", "g"], ["e", ROOT, "", "reply"], ["broadcast", "1"]] };
    const tags = buildNip29ThreadReplyTags(root, "g", RELAY);
    expect(tags).toContainEqual(["e", ROOT, "", "root"]);
    expect(tags).toContainEqual(["e", PARENT, "", "reply"]);
  });
});

describe("NIP-7D threads", () => {
  const thread = (content: string, ...tags: string[][]) => ({ kind: 11, content, tags: [["h", "g"], ...tags] });

  it("is a timeline row of its own", () => {
    expect(isNip29ThreadOnly(thread("body", ["title", "Hi"]))).toBe(false);
  });

  it("reads the title, then Nostrord's older subject, then the first line", () => {
    expect(nip29ThreadTitle(thread("body", ["subject", "S"], ["title", " A \n T "]))).toBe("A T");
    expect(nip29ThreadTitle(thread("body", ["title", " "], ["subject", "S"]))).toBe("S");
    expect(nip29ThreadTitle(thread("\nfirst line\nsecond"))).toBe("first line");
    expect(nip29ThreadTitle(thread(""))).toBeUndefined();
    expect(nip29ThreadTitle({ kind: 9, content: "x", tags: [["title", "no"]] })).toBeUndefined();
  });

  it("matches a search on the title without repeating an untitled thread's first line", () => {
    expect(nip29SearchText(thread("body", ["title", "Hello"]))).toBe("Hello\nbody");
    expect(nip29SearchText(thread("body"))).toBe("body");
    expect(nip29NotificationText(thread("body", ["title", "Hello"]))).toBe("Hello");
  });

  it("creates one with the title NIP-7D names", () => {
    expect(buildNip29ThreadTags("  My\n thread ", "g")).toEqual([["h", "g"], ["title", "My thread"]]);
  });

  const root = { id: ROOT, kind: 11, pubkey: AUTHOR };

  it("answers with the NIP-22 comment Flotilla (#E) and Nostrord (#K) look for", () => {
    const tags = buildNip29CommentTags(root, "g", RELAY);
    expect(tags).toEqual([
      ["h", "g"],
      ["E", ROOT, RELAY, AUTHOR], ["K", "11"], ["P", AUTHOR],
      ["e", ROOT, RELAY, AUTHOR], ["k", "11"], ["p", AUTHOR],
    ]);
    const comment = { kind: 1111, content: "", tags };
    expect(nip29ThreadRootOf(comment)).toBe(ROOT);
    expect(nip29CommentParentOf(comment)).toBeUndefined();
  });

  it("names the thread as the parent of an answer to a comment, as NIP-7D asks, and points at the comment", () => {
    const parent = { id: PARENT, pubkey: "d".repeat(64) };
    const tags = buildNip29CommentTags(root, "g", RELAY, { parent });
    expect(tags).toEqual([
      ...buildNip29CommentTags(root, "g", RELAY),
      ["q", PARENT, RELAY, parent.pubkey], ["p", parent.pubkey],
    ]);
    const reply = { kind: 1111, content: withNip29CommentPointer("Tuesday", root, parent, RELAY), tags };
    expect(reply.content).toMatch(/^nostr:nevent1\w+\n\nTuesday$/);
    expect(nip29ThreadRootOf(reply)).toBe(ROOT);
    expect(nip29CommentParentOf(reply)).toBe(PARENT);
    expect(nip29Body(reply)).toBe("Tuesday");
    expect(nip29AddressedTo(reply, parent.pubkey)).toBe(true);
    expect(withNip29CommentPointer("Tuesday", root, undefined, RELAY)).toBe("Tuesday");
  });

  it("drops the thread's own authors and kind to fit a tag cap, never the thread or the comment answered", () => {
    const parent = { id: PARENT, pubkey: AUTHOR };
    const tags = buildNip29CommentTags(root, "g", RELAY, { drop: "Ppk", parent });
    expect(tags.map(([n]) => n)).toEqual(["h", "E", "K", "e", "q", "p"]);
    const reply = { kind: 1111, content: withNip29CommentPointer("hi", root, parent, RELAY), tags };
    expect(nip29ThreadRootOf(reply)).toBe(ROOT);
    expect(nip29CommentParentOf(reply)).toBe(PARENT);
    expect(nip29Body(reply)).toBe("hi");
  });

  it("knows a nested comment's parent", () => {
    expect(nip29CommentParentOf({ kind: 1111, content: "", tags: [["E", ROOT], ["K", "11"], ["e", PARENT], ["k", "1111"]] })).toBe(PARENT);
  });
});

describe("isThreadAnnouncement", () => {
  const threads = new Map([[ROOT, { pubkey: AUTHOR, created_at: 1000 }]]);
  const nevent = `nostr:${nip19.neventEncode({ id: ROOT, author: AUTHOR, relays: [RELAY], kind: 11 })}`;
  const msg = (over: object = {}) => ({ kind: 9, pubkey: AUTHOR, content: nevent, created_at: 1002, ...over });

  it("is the pointer a thread's author posts beside it, bare or as Nostrord words it", () => {
    expect(isThreadAnnouncement(msg(), threads)).toBe(true);
    expect(isThreadAnnouncement(msg({ content: `Started a thread: My title\n${nevent}` }), threads)).toBe(true);
    expect(isThreadAnnouncement(msg({ content: `Started a thread\n${nevent}` }), threads)).toBe(true);
  });

  it("is not a share with words, by someone else, later, or of a thread that isn't loaded", () => {
    expect(isThreadAnnouncement(msg({ content: `look ${nevent}` }), threads)).toBe(false);
    expect(isThreadAnnouncement(msg({ pubkey: PARENT }), threads)).toBe(false);
    expect(isThreadAnnouncement(msg({ created_at: 9000 }), threads)).toBe(false);
    expect(isThreadAnnouncement(msg(), new Map([[PARENT, { pubkey: AUTHOR, created_at: 1000 }]]))).toBe(false);
  });
});

describe("nip29AddressedTo", () => {
  const comment = (...tags: string[][]) => ({ kind: 1111, content: "hi", tags: [["E", ROOT], ["K", "11"], ["P", AUTHOR], ...tags] });

  it("takes Nostrord's comment on a thread, which names its author in P alone", () => {
    expect(nip29AddressedTo(comment(), AUTHOR)).toBe(true);
    expect(nip29AddressedTo(comment(["e", ROOT]), AUTHOR)).toBe(true);
  });

  it("gives an answer to another comment to that comment's author only", () => {
    const nested = comment(["e", PARENT], ["p", "d".repeat(64)]);
    expect(nip29AddressedTo(nested, AUTHOR)).toBe(false);
    expect(nip29AddressedTo(nested, "d".repeat(64))).toBe(true);
  });
});

describe("isGeneralComment", () => {
  it("is a comment on a thread in no group", () => {
    const tags = [["E", ROOT], ["K", "11"]];
    expect(isGeneralComment({ kind: 1111, tags })).toBe(true);
    expect(isGeneralComment({ kind: 1111, tags: [["h", "g"], ...tags] })).toBe(false);
    expect(isGeneralComment({ kind: 1111, tags: [["E", ROOT], ["K", "1621"]] })).toBe(false);
  });
});

describe("a Flotilla reply to a comment", () => {
  // Its tags name the thread as the parent; only the text's pointer and `q` name the comment.
  const nevent = nip19.neventEncode({ id: PARENT, author: AUTHOR });
  const tags = [["K", "11"], ["E", ROOT], ["k", "11"], ["e", ROOT], ["p", "d".repeat(64)], ["q", PARENT, RELAY, AUTHOR], ["p", AUTHOR, RELAY]];
  const reply = { kind: 1111, content: `nostr:${nevent}\n\nTuesday`, tags };

  it("answers the comment it points at, and says only its own text", () => {
    expect(nip29CommentParentOf(reply)).toBe(PARENT);
    expect(nip29Body(reply)).toBe("Tuesday");
    expect(nip29NotificationText(reply)).toBe("Tuesday");
    expect(nip29AddressedTo(reply, AUTHOR)).toBe(true);
  });

  it("still answers it after an edit that dropped the pointer", () => {
    expect(nip29CommentParentOf({ ...reply, content: "Wednesday" })).toBe(PARENT);
  });

  it("leaves a quote inside a comment a quote", () => {
    expect(nip29CommentParentOf({ ...reply, content: `see nostr:${nevent}` })).toBeUndefined();
  });
});
