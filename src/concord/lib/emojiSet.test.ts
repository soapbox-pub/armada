import { describe, expect, it } from "vitest";

import {
  EMOJI_SET_CAP,
  emojiImetaUrls,
  emojiTags,
  encodeEmojiList,
  encodeEmojiSetContent,
  parseEmojiList,
  parseEmojiSetContent,
  readRumorEmoji,
  withEditedEmoji,
  withoutSealedEmoji,
  EMOJI_PER_MESSAGE_MAX,
} from "@/concord/lib/emojiSet";

const ptr = (n: number) => ({
  url: `https://blossom.example/${n.toString(16).padStart(64, "0")}`,
  key: "a".repeat(64),
  nonce: "b".repeat(32),
  hash: n.toString(16).padStart(64, "c"),
});

describe("Emoji Set content (CORD-04 §11)", () => {
  it("reads the list's pointer and keeps fields it doesn't know", () => {
    const parsed = parseEmojiSetContent(JSON.stringify({ set: ptr(1), future: [1] }));
    expect(parsed.set).toEqual(ptr(1));
    expect(JSON.parse(encodeEmojiSetContent(parsed.raw, ptr(2)))).toEqual({ set: ptr(2), future: [1] });
    expect(JSON.parse(encodeEmojiSetContent(parsed.raw, undefined))).toEqual({ future: [1] });
  });

  it.each([
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["no set", "{}"],
    ["a set that isn't a pointer", JSON.stringify({ set: { ...ptr(1), key: "A".repeat(64) } })],
    ["a short nonce", JSON.stringify({ set: { ...ptr(1), nonce: "b".repeat(24) } })],
  ])("reads %s as an empty set", (_name, content) => {
    expect(parseEmojiSetContent(content).set).toBeUndefined();
  });
});

describe("Emoji Set list (CORD-04 §11)", () => {
  const entry = (shortcode: string, n: number, m = "image/png") => ({ shortcode, image: ptr(n), m });

  it("drops a misshapen entry alone and keeps the first of a repeated shortcode", () => {
    const list = parseEmojiList(JSON.stringify({
      emoji: [
        entry("party-parrot", 1, "image/gif"),
        entry("bad code", 2),
        entry("svg", 3, "image/svg+xml"),
        "nope",
        entry("party-parrot", 4),
        entry("x".repeat(33), 5),
        entry("blob_wave", 6),
      ],
    }));
    expect(list.entries.map((e) => [e.shortcode, e.image.url])).toEqual([
      ["party-parrot", ptr(1).url],
      ["blob_wave", ptr(6).url],
    ]);
  });

  it("keeps the first 500 entries that remain", () => {
    const emoji = Array.from({ length: EMOJI_SET_CAP + 5 }, (_, i) => entry(`e${i}`, i));
    expect(parseEmojiList(JSON.stringify({ emoji })).entries).toHaveLength(EMOJI_SET_CAP);
  });

  it.each([["not JSON", "x"], ["an array", "[]"], ["no emoji array", "{\"emoji\":{}}"]])("reads %s as empty", (_n, text) => {
    expect(parseEmojiList(text).entries).toEqual([]);
  });

  it("round-trips unknown fields on the list, each entry and each image", () => {
    const text = JSON.stringify({ v: 2, emoji: [{ ...entry("blob", 1), alt: "a blob", image: { ...ptr(1), ext: "png" } }] });
    expect(JSON.parse(encodeEmojiList(parseEmojiList(text)))).toEqual(JSON.parse(text));
  });
});

describe("emoji in a rumor (CORD-04 §11)", () => {
  const sealed = { shortcode: "party-parrot", image: ptr(7), m: "image/gif" as const };

  it("reads back what emojiTags writes", () => {
    const { sealed: got, plain } = readRumorEmoji(emojiTags(sealed));
    expect(plain.size).toBe(0);
    expect(got.get("party-parrot")).toEqual({ shortcode: "party-parrot", pointer: ptr(7), m: "image/gif" });
  });

  it("reads a tag no imeta describes as plain NIP-30", () => {
    expect(readRumorEmoji([["emoji", "soapbox", "https://example.com/s.png"]]).plain.get("soapbox")).toBe("https://example.com/s.png");
  });

  it("leaves text when the imeta is ambiguous, incomplete or of another type", () => {
    const [tag, imeta] = emojiTags(sealed);
    const cases = [
      [tag, imeta, imeta],
      [tag, imeta.filter((f) => !f.startsWith("ox "))],
      [tag, imeta.map((f) => (f === "m image/gif" ? "m image/svg+xml" : f))],
      [tag, imeta.map((f) => (f.startsWith("encryption-algorithm") ? "encryption-algorithm xchacha20" : f))],
    ];
    for (const tags of cases) {
      const read = readRumorEmoji(tags);
      expect(read.sealed.size + read.plain.size).toBe(0);
      expect([...read.rejected]).toEqual(["party-parrot"]);
    }
  });

  it("leaves text, not a plain emoji, where an imeta names the URL without its encryption", () => {
    // Loaded as plain, the blob would be fetched from every viewer as an image.
    const tags = [["emoji", "lgtm", ptr(3).url], ["imeta", `url ${ptr(3).url}`, "m image/png"]];
    const read = readRumorEmoji(tags);
    expect(read.plain.size + read.sealed.size).toBe(0);
    expect(read.rejected.has("lgtm")).toBe(true);
  });

  it("reads a shortcode outside §11's alphabet, and emoji past one message's cap, as text", () => {
    const named = (shortcode: string, n: number) => emojiTags({ shortcode, image: ptr(n), m: "image/png" as const });
    expect(readRumorEmoji(named("has.dot", 1)).rejected.has("has.dot")).toBe(true);
    const many = Array.from({ length: EMOJI_PER_MESSAGE_MAX + 1 }, (_, i) => named(`e${i}`, i + 1)).flat();
    const read = readRumorEmoji(many);
    expect(read.sealed.size).toBe(EMOJI_PER_MESSAGE_MAX);
    expect(read.rejected.has(`e${EMOJI_PER_MESSAGE_MAX}`)).toBe(true);
  });

  it("names the imeta URLs that are emoji, not attachments", () => {
    expect([...emojiImetaUrls([...emojiTags(sealed), ["imeta", "url https://f.example/doc.pdf"]])]).toEqual([ptr(7).url]);
  });

  it("names no URL for an emoji that doesn't read as encrypted, so it can't hide an attachment", () => {
    const tags = [["emoji", "doc", "https://f.example/doc.pdf"], ["imeta", "url https://f.example/doc.pdf", "m application/pdf"]];
    expect(emojiImetaUrls(tags).size).toBe(0);
  });
});

describe("an edit's emoji (CORD-04 §11)", () => {
  const party = { shortcode: "party", image: ptr(1), m: "image/png" as const };
  const wave = { shortcode: "wave", image: ptr(2), m: "image/png" as const };
  const attachment = ["imeta", `url ${ptr(9).url}`, "m image/jpeg", "encryption-algorithm aes-gcm", `decryption-key ${"d".repeat(64)}`, `decryption-nonce ${"e".repeat(32)}`, `ox ${"f".repeat(64)}`];
  const drawn = (tags: string[][]) => {
    const read = readRumorEmoji(tags);
    return { sealed: [...read.sealed.keys()].sort(), plain: [...read.plain.keys()].sort(), rejected: [...read.rejected].sort() };
  };

  it("lays the edit's emoji over the original's, shortcode by shortcode, keeping its attachments", () => {
    const original = [["channel", "x"], ...emojiTags(party), ["emoji", "old", "https://example.com/old.png"], attachment];
    const tags = withEditedEmoji(original, [["e", "target"], ...emojiTags(wave)]);
    expect(drawn(tags)).toEqual({ sealed: ["party", "wave"], plain: ["old"], rejected: [] });
    expect(tags).toContainEqual(attachment);
    expect(tags).toContainEqual(["channel", "x"]);
    expect(tags.filter((t) => t[0] === "imeta")).toHaveLength(3);
  });

  it("draws a shortcode the edit names as the edit says, or as text when its tags don't read", () => {
    const repainted = { ...party, image: ptr(3) };
    const tags = withEditedEmoji(emojiTags(party), emojiTags(repainted));
    expect(readRumorEmoji(tags).sealed.get("party")?.pointer).toEqual(ptr(3));
    const [tag, imeta] = emojiTags(repainted);
    expect(drawn(withEditedEmoji(emojiTags(party), [tag, imeta, imeta]))).toEqual({ sealed: [], plain: [], rejected: [] });
  });

  it("puts the edit's emoji first under a message's cap, and leaves no imeta unclaimed past it", () => {
    const many = Array.from({ length: EMOJI_PER_MESSAGE_MAX }, (_, i) => emojiTags({ shortcode: `e${i}`, image: ptr(i + 10), m: "image/png" })).flat();
    const text = [...Array.from({ length: EMOJI_PER_MESSAGE_MAX }, (_, i) => `:e${i}:`), ":wave:"].join(" ");
    const tags = withEditedEmoji(many, emojiTags(wave), text);
    const read = readRumorEmoji(tags);
    expect(read.sealed.has("wave")).toBe(true);
    expect(read.sealed.size).toBe(EMOJI_PER_MESSAGE_MAX);
    expect(read.rejected.size).toBe(0);
    // Every imeta left is an emoji's, so none reads as an attachment.
    const imetaUrls = tags.filter((t) => t[0] === "imeta").map((t) => t[1].slice(4));
    expect(imetaUrls.every((url) => emojiImetaUrls(tags).has(url))).toBe(true);
  });

  it("drops an emoji the edited text no longer shows", () => {
    const repainted = { ...wave, image: ptr(3) };
    const tags = withEditedEmoji([...emojiTags(party), ...emojiTags(wave)], emojiTags(repainted), "just :wave: now");
    expect(drawn(tags)).toEqual({ sealed: ["wave"], plain: [], rejected: [] });
    expect(readRumorEmoji(tags).sealed.get("wave")?.pointer).toEqual(ptr(3));
  });

  it("leaves the original's emoji under an edit carrying none", () => {
    const original = [...emojiTags(party), attachment];
    expect(withEditedEmoji(original, [["e", "target"]])).toEqual(original);
  });

  it("takes nothing but emoji that read from the edit, never an attachment", () => {
    const [tag, imeta] = emojiTags(wave);
    const tags = withEditedEmoji([attachment], [
      ["e", "target"],
      ["p", "f".repeat(64)],
      tag,
      imeta.filter((f) => !f.startsWith("ox ")), // malformed: not taken, not an attachment either
      ["imeta", "url https://f.example/x.jpg"],
      ["emoji", "cat", ptr(9).url], // names the original's attachment
    ]);
    expect(tags).toEqual([attachment]);
    expect(drawn(tags)).toEqual({ sealed: [], plain: [], rejected: [] });
  });
});

describe("an event leaving the Community (CORD-04 §11)", () => {
  it("drops every emoji an imeta describes, keys and all, and keeps plain emoji and attachments", () => {
    const attachment = ["imeta", "url https://f.example/cat.jpg", "m image/jpeg", `decryption-key ${"d".repeat(64)}`];
    const [tag, imeta] = emojiTags({ shortcode: "party", image: ptr(1), m: "image/png" });
    const plain = ["emoji", "wave", "https://example.com/wave.png"];
    // Ambiguous, so not drawn, but its imeta still carries keys.
    const twice = emojiTags({ shortcode: "lgtm", image: ptr(2), m: "image/png" });
    const tags = [["p", "f".repeat(64)], tag, imeta, plain, attachment, ...twice, twice[1]];
    expect(withoutSealedEmoji(tags)).toEqual([["p", "f".repeat(64)], plain, attachment]);
    expect(JSON.stringify(withoutSealedEmoji(tags))).not.toContain("decryption-key " + "a".repeat(64));
  });
});
