// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { SealedEmoji } from "@/concord/lib/emojiSet";
import { rememberSealedEmoji } from "@/concord/lib/sealedEmoji";

import { concordEmojiReactionTags } from "./useTransport";

const setCopy: SealedEmoji = { shortcode: "party", pointer: { url: "https://blossom.example/set", key: "a".repeat(64), nonce: "b".repeat(32), hash: "9".repeat(64) }, m: "image/png" };
const oldCopy: SealedEmoji = { ...setCopy, pointer: { ...setCopy.pointer, url: "https://blossom.example/old", key: "c".repeat(64) } };
const keyOf = (tags: string[][]) => tags.find((t) => t[0] === "imeta")?.find((v) => v.startsWith("decryption-key "))?.slice("decryption-key ".length);

describe("a Concord reaction's emoji tags (CORD-04 §11)", () => {
  it("carries the keys of the chip it joins, so it counts there", () => {
    rememberSealedEmoji([setCopy]);
    expect(keyOf(concordEmojiReactionTags({ key: ":party:", content: ":party:", emojiUrl: oldCopy.pointer.url, sealed: oldCopy }))).toBe("c".repeat(64));
    // A chip drawn by the Set's URL alone, as a client that sends no keys draws it: none.
    expect(concordEmojiReactionTags({ key: ":party:", content: ":party:", emojiUrl: setCopy.pointer.url, sealed: null })).toEqual([["emoji", "party", setCopy.pointer.url]]);
  });

  it("joins a chip of the Emoji Set's own image with the Set's keys, not a reactor's that don't open it", () => {
    rememberSealedEmoji([setCopy]);
    const wrongKeys: SealedEmoji = { ...setCopy, pointer: { ...setCopy.pointer, key: "d".repeat(64) } };
    expect(keyOf(concordEmojiReactionTags({ key: ":party:", content: ":party:", emojiUrl: setCopy.pointer.url, sealed: wrongKeys }))).toBe("a".repeat(64));
  });

  it("takes the Emoji Set's keys for a URL picked from the palette", () => {
    rememberSealedEmoji([setCopy]);
    expect(keyOf(concordEmojiReactionTags({ key: ":party:", content: ":party:", emojiUrl: setCopy.pointer.url }))).toBe("a".repeat(64));
    expect(concordEmojiReactionTags({ key: "🔥", content: "🔥", emojiUrl: undefined, sealed: oldCopy })).toEqual([]);
  });
});
