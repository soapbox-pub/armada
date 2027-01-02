import { describe, expect, it } from "vitest";

import { readRumorEmoji } from "@/concord/lib/emojiSet";

import { collectEmojiTags, emojisCarriedBy, isRenderableReactionKey } from "./customEmoji";

describe("isRenderableReactionKey", () => {
  it("renders unicode emoji", () => {
    expect(isRenderableReactionKey("👍")).toBe(true);
    expect(isRenderableReactionKey("❤️")).toBe(true);
    expect(isRenderableReactionKey("🇺🇸")).toBe(true); // flag (regional indicators)
    expect(isRenderableReactionKey("👨‍👩‍👧‍👦")).toBe(true); // ZWJ family sequence
  });

  it("renders custom emoji shortcodes only with a resolved url", () => {
    expect(isRenderableReactionKey(":soapbox:", "https://example.com/e.png")).toBe(true);
    expect(isRenderableReactionKey(":soapbox:")).toBe(false);
    expect(isRenderableReactionKey(":soapbox:", "")).toBe(false);
  });

  it("reads a numbered shortcode (`boom~1`) in a reaction and when tagging a send", () => {
    const url = "https://example.com/boom.gif";
    expect(isRenderableReactionKey(":boom~1:", url)).toBe(true);
    expect(isRenderableReactionKey(":boom~1:")).toBe(false);
    expect(collectEmojiTags("a :boom~1: b", [{ shortcode: "boom~1", url }])).toEqual([["emoji", "boom~1", url]]);
  });

  it("rejects raw URLs pasted as reaction content", () => {
    expect(isRenderableReactionKey("https://example.com/some/very/long/path/that/does/not/resolve.png")).toBe(false);
    expect(isRenderableReactionKey("http://foo.bar")).toBe(false);
    expect(isRenderableReactionKey("www.example.com")).toBe(false);
    expect(isRenderableReactionKey("wss://relay.example.com")).toBe(false);
  });

  it("rejects whitespace and long junk text", () => {
    expect(isRenderableReactionKey("")).toBe(false);
    expect(isRenderableReactionKey("this is not an emoji")).toBe(false);
    expect(isRenderableReactionKey("looooooooong")).toBe(false);
  });
});

describe("collectEmojiTags with a community emoji (CORD-04 §11)", () => {
  const sealed = {
    shortcode: "party",
    url: "https://blossom.example/party",
    sealed: {
      shortcode: "party",
      pointer: { url: "https://blossom.example/party", key: "a".repeat(64), nonce: "b".repeat(32), hash: "c".repeat(64) },
      m: "image/png" as const,
    },
  };
  const plain = { shortcode: "wave", url: "https://example.com/wave.png" };

  it("carries its keys only when the event stays inside the Community's encryption", () => {
    const inside = collectEmojiTags("hi :party: :wave:", [sealed, plain], { sealed: true });
    expect(inside).toContainEqual(["emoji", "party", sealed.url]);
    expect(inside.find((t) => t[0] === "imeta")).toContain(`decryption-key ${"a".repeat(64)}`);
    expect(inside).toContainEqual(["emoji", "wave", plain.url]);
  });

  it("leaves it out of anything else, such as a public status", () => {
    expect(collectEmojiTags("hi :party: :wave:", [sealed, plain])).toEqual([["emoji", "wave", plain.url]]);
  });

  it("reads a message's own emoji back as entries that tag the same way again", () => {
    const sent = collectEmojiTags("hi :party: :wave:", [sealed, plain], { sealed: true });
    const carried = emojisCarriedBy(sent);
    expect(carried).toEqual(expect.arrayContaining([plain, sealed]));
    expect(collectEmojiTags("hi :party: :wave:", carried, { sealed: true })).toEqual(expect.arrayContaining(sent));
    // An edit keeps a message's emoji over a palette that now draws the shortcode otherwise.
    const repainted = { ...plain, url: "https://example.com/other.png" };
    expect(collectEmojiTags(":wave:", [repainted, ...carried], { sealed: true })).toEqual([["emoji", "wave", plain.url]]);
  });

  it("describes an image two shortcodes share once, so a reader doesn't call it ambiguous", () => {
    const alias = { ...sealed, shortcode: "tada", sealed: { ...sealed.sealed, shortcode: "tada" } };
    const tags = collectEmojiTags(":party: :tada:", [sealed, alias], { sealed: true });
    expect(tags.filter((t) => t[0] === "emoji").map((t) => t[1])).toEqual(["party", "tada"]);
    expect(tags.filter((t) => t[0] === "imeta")).toHaveLength(1);
    const read = readRumorEmoji(tags);
    expect([...read.sealed.keys()]).toEqual(["party", "tada"]);
  });
});
