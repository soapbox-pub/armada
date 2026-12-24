import { describe, expect, it } from "vitest";

import { emojiTags } from "@/concord/lib/emojiSet";
import { attachmentImetas, attachmentSetTags, withEditedAttachments } from "@/lib/editedAttachments";

const photo = (name: string) => ["imeta", `url https://blossom.example/${name}.png`, "m image/png"];
const wave = emojiTags({
  shortcode: "wave",
  image: { url: `https://blossom.example/${"9".padStart(64, "0")}`, key: "a".repeat(64), nonce: "b".repeat(32), hash: "9".padStart(64, "c") },
  m: "image/png",
});

describe("attachmentImetas", () => {
  it("leaves out an emoji's imeta (CORD-04 §11)", () => {
    expect(attachmentImetas([["p", "x"], ...wave, photo("a")])).toEqual([photo("a")]);
  });
});

describe("withEditedAttachments", () => {
  it("keeps the original's attachments under an edit naming none", () => {
    const original = [["p", "x"], photo("a")];
    expect(withEditedAttachments(original, [["e", "id"], ...wave])).toEqual(original);
  });

  it("drops every attachment, but no emoji, under an edit naming the empty set", () => {
    const original = [["p", "x"], ...wave, photo("a")];
    expect(withEditedAttachments(original, [["e", "id"], ...wave, ...attachmentSetTags([])])).toEqual([["p", "x"], ...wave]);
  });

  it("replaces the whole set with the edit's, leaving other tags and emoji alone", () => {
    const original = [["p", "x"], ...wave, photo("a"), photo("b")];
    expect(withEditedAttachments(original, [["e", "id"], photo("c"), photo("b")])).toEqual([["p", "x"], ...wave, photo("c"), photo("b")]);
  });
});
