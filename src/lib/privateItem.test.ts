import { nip19 } from "nostr-tools";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { describe, expect, it } from "vitest";

import {
  MAX_PRIVATE_ITEM_BYTES,
  PRIVATE_ITEM_TAG,
  findPrivateItem,
  parsePrivateItems,
  privateItemFits,
  privateItemMessage,
  privateThemeItem,
  referencedEmbedTags,
} from "@/lib/privateItem";
import { parseDittoTheme } from "@/lib/themeEvent";

import type { NostrRumor } from "@/lib/nostrRumor";

const senderSk = generateSecretKey();
const sender = getPublicKey(senderSk);
const otherSk = generateSecretKey();
const other = getPublicKey(otherSk);

const theme = privateThemeItem(
  { title: "Dusk", colors: { background: "240 20% 10%", text: "0 0% 95%", primary: "280 80% 60%" } },
  sender,
  1_700_000_000,
);

function message(item: NostrRumor, author = sender, kind = 14) {
  const { content, tags } = privateItemMessage(item);
  return { kind, pubkey: author, content, tags: [["p", other], ...tags] };
}

describe("privateItem", () => {
  it("carries a theme the sender never published, as a parseable 36767", () => {
    expect(theme.kind).toBe(36767);
    const parsed = parseDittoTheme(theme);
    expect(parsed?.title).toBe("Dusk");
    expect(theme.tags).toContainEqual(["c", expect.stringMatching(/^#/), "primary"]);
  });

  it("puts the item's naddr in the content", () => {
    const { content, tags } = privateItemMessage(theme);
    const naddr = content.split("nostr:")[1];
    const decoded = nip19.decode(naddr);
    expect(decoded.type).toBe("naddr");
    expect(content.startsWith("nostr:naddr1")).toBe(true);
    expect(tags).toHaveLength(1);
    expect(tags[0][0]).toBe(PRIVATE_ITEM_TAG);
  });

  it("reads back the sender's own unsigned item, with its id recomputed", () => {
    const [item] = parsePrivateItems(message(theme));
    expect(item).toEqual(theme);
  });

  it("finds the carried item by the naddr's coordinate", () => {
    const items = parsePrivateItems(message(theme));
    const identifier = theme.tags.find(([n]) => n === "d")![1];
    expect(findPrivateItem(items, { kind: 36767, pubkey: sender, identifier })).toEqual(theme);
    expect(findPrivateItem(items, { kind: 36767, pubkey: other, identifier })).toBeUndefined();
    expect(findPrivateItem(items, { kind: 30030, pubkey: sender, identifier })).toBeUndefined();
  });

  it("refuses an unsigned item claiming someone else as its author", () => {
    const forged = { ...theme, pubkey: other };
    expect(parsePrivateItems(message(forged))).toEqual([]);
  });

  it("accepts someone else's item when it carries their valid signature", () => {
    const pack = finalizeEvent({
      kind: 30030,
      created_at: 1_700_000_000,
      content: "",
      tags: [["d", "cats"], ["title", "Cats"], ["emoji", "cat", "https://example.com/cat.png"]],
    }, otherSk);
    const [item] = parsePrivateItems(message(pack));
    expect(item.id).toBe(pack.id);
    expect(item.pubkey).toBe(other);
    expect("sig" in item).toBe(false);

    const tampered = { ...pack, tags: [...pack.tags, ["emoji", "dog", "https://example.com/dog.png"]] };
    expect(parsePrivateItems(message(tampered))).toEqual([]);
  });

  it("reads nothing off a message that isn't a sealed kind-14", () => {
    expect(parsePrivateItems(message(theme, sender, 9))).toEqual([]);
  });

  it("ignores kinds other than themes and sticker packs, and junk", () => {
    const note = { ...theme, kind: 1 };
    expect(parsePrivateItems({ kind: 14, pubkey: sender, tags: [[PRIVATE_ITEM_TAG, JSON.stringify(note)]] })).toEqual([]);
    expect(parsePrivateItems({ kind: 14, pubkey: sender, tags: [[PRIVATE_ITEM_TAG, "{not json"]] })).toEqual([]);
    const noD = { ...theme, tags: theme.tags.filter(([n]) => n !== "d") };
    expect(parsePrivateItems({ kind: 14, pubkey: sender, tags: [[PRIVATE_ITEM_TAG, JSON.stringify(noD)]] })).toEqual([]);
  });

  it("refuses to build a message for an item outside the shareable kinds", () => {
    expect(() => privateItemMessage({ ...theme, kind: 1 })).toThrow();
  });

  it("caps the size of a carried item", () => {
    expect(privateItemFits(theme)).toBe(true);
    const huge: NostrRumor = {
      ...theme,
      kind: 30030,
      tags: [["d", "big"], ...Array.from({ length: 600 }, (_, i) => ["emoji", `e${i}`, `https://example.com/${"x".repeat(40)}${i}.png`])],
    };
    expect(JSON.stringify(huge).length).toBeGreaterThan(MAX_PRIVATE_ITEM_BYTES);
    expect(privateItemFits(huge)).toBe(false);
  });

  it("keeps an embed only while the text still links to its item, once", () => {
    const { content, tags } = privateItemMessage(theme);
    const other = privateItemMessage({ ...theme, tags: [["d", "other"], ...theme.tags.filter(([n]) => n !== "d")] });
    const all = [...tags, ...tags, ...other.tags, ["emoji", "x", "https://example.com/x.png"]];
    expect(referencedEmbedTags(all, `look\n${content}`)).toEqual(tags);
    expect(referencedEmbedTags(all, `${content} ${other.content}`)).toEqual([...tags, ...other.tags]);
    expect(referencedEmbedTags(all, "the link was deleted")).toEqual([]);
    expect(referencedEmbedTags([[PRIVATE_ITEM_TAG, "{not json"]], content)).toEqual([]);
  });
});
