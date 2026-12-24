import { describe, expect, it } from "vitest";

import { excerptIn, excerptToSend, MAX_EXCERPT_LENGTH, replyExcerptOf, shownExcerpt } from "@/lib/replyExcerpt";

describe("reply excerpts", () => {
  it("finds rendered text in its markdown source", () => {
    const content = "# Plan\n\nWe ship **on Friday**, then\n- fix the _docs_\n> quoted `code`";
    expect(excerptIn(content, "ship on Friday, then")).toBe(true);
    expect(excerptIn(content, "then fix the docs")).toBe(true);
    expect(excerptIn(content, "Plan We ship")).toBe(true);
    expect(excerptIn(content, "quoted code")).toBe(true);
  });

  it("refuses text the parent doesn't say", () => {
    expect(excerptIn("We ship on Friday", "We ship on Monday")).toBe(false);
    expect(excerptIn("We ship on Friday", "   ")).toBe(false);
  });

  it("never quotes what a spoiler hides, sent or shown", () => {
    const content = "The killer is ||the **butler**, really|| so there";
    for (const hidden of ["the butler", "butler, really so", "is the butler"]) {
      expect(excerptToSend(content, hidden)).toBeUndefined();
      expect(shownExcerpt({ tags: [["excerpt", hidden]] }, content)).toBeUndefined();
    }
    expect(excerptToSend(content, "The killer")).toBe("The killer");
    expect(excerptToSend(content, "so there")).toBe("so there");
    // Text between two spoilers is held back too; a lone `||` hides nothing.
    expect(excerptIn("||a|| middle ||b||", "middle")).toBe(false);
    expect(excerptIn("either || or", "either or")).toBe(true);
  });

  it("reads the tag, ignoring an empty or oversized one", () => {
    expect(replyExcerptOf({ tags: [["q", "x"], ["excerpt", "  on\nFriday "]] })).toBe("on Friday");
    expect(replyExcerptOf({ tags: [["excerpt", ""]] })).toBeUndefined();
    expect(replyExcerptOf({ tags: [["excerpt", "a".repeat(MAX_EXCERPT_LENGTH + 1)]] })).toBeUndefined();
    expect(replyExcerptOf({ tags: [] })).toBeUndefined();
  });

  it("shows an excerpt only while the parent still says it", () => {
    const reply = { tags: [["excerpt", "on Friday"]] };
    expect(shownExcerpt(reply, "We ship on Friday")).toBe("on Friday");
    // Edited away, or the parent is gone: the reply falls back to the whole parent.
    expect(shownExcerpt(reply, "We ship next week")).toBeUndefined();
    expect(shownExcerpt(reply, undefined)).toBeUndefined();
  });

  it("sends a partial selection only", () => {
    expect(excerptToSend("We ship on Friday", " on\nFriday ")).toBe("on Friday");
    expect(excerptToSend("We ship on Friday", "We ship on Friday")).toBeUndefined();
    expect(excerptToSend("We ship on Friday", "something else")).toBeUndefined();
    expect(excerptToSend("We ship on Friday", undefined)).toBeUndefined();
    const long = "word ".repeat(200);
    expect(excerptToSend(long + "end", long)).toBeUndefined();
  });
});
