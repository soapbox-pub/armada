import { describe, expect, it } from "vitest";

import { holdHotAuthors, holdHotIds, isHotAuthor, isHotRead } from "@/lib/hotAuthors";

describe("isHotRead", () => {
  it("is hot only while held, and only for reads naming nothing else", () => {
    expect(isHotRead([{ kinds: [1059], authors: ["a"] }])).toBe(false);
    const release = holdHotAuthors(["a", "b"]);
    expect(isHotAuthor("a")).toBe(true);
    expect(isHotRead([{ kinds: [1059], authors: ["a", "b"], limit: 50 }, { kinds: [1059], authors: ["b"], until: 5 }])).toBe(true);
    // The live subscription names every address: not the open Channel's read.
    expect(isHotRead([{ kinds: [1059], authors: ["a", "z"] }])).toBe(false);
    expect(isHotRead([{ kinds: [1059], "#p": ["a"] }])).toBe(false);
    expect(isHotRead([])).toBe(false);
    release();
    expect(isHotRead([{ kinds: [1059], authors: ["a"] }])).toBe(false);
  });

  it("takes a fetch by id while its ids are held", () => {
    const release = holdHotIds(["x", "y"]);
    expect(isHotRead([{ ids: ["x", "y"] }])).toBe(true);
    expect(isHotRead([{ ids: ["x", "q"] }])).toBe(false);
    release();
    expect(isHotRead([{ ids: ["x"] }])).toBe(false);
  });
});
