import { nip44 } from "nostr-tools";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { describe, expect, it } from "vitest";

import {
  emojiPackHasPrivateContent,
  mergePrivatePackTags,
  parsePrivateTags,
  privatePackIdentifier,
} from "@/lib/emojiPackEvent";

const pack = { id: "a".repeat(64), pubkey: "b".repeat(64), kind: 30030, created_at: 1, content: "", tags: [["d", "pack-1"]] };

describe("emojiPackEvent", () => {
  it("keeps only string-array tags of a payload", () => {
    expect(parsePrivateTags(JSON.stringify([["title", "Cats"], ["emoji", "cat", "https://e/cat.png"], ["bad", 1], "x"])))
      .toEqual([["title", "Cats"], ["emoji", "cat", "https://e/cat.png"]]);
    expect(parsePrivateTags("{}")).toEqual([]);
    expect(() => parsePrivateTags("not json")).toThrow();
  });

  it("calls a pack private only for a NIP-44 payload in its content", () => {
    const sk = generateSecretKey();
    const payload = nip44.encrypt("[]", nip44.getConversationKey(sk, getPublicKey(sk)));
    expect(emojiPackHasPrivateContent(pack)).toBe(false);
    expect(emojiPackHasPrivateContent({ ...pack, content: payload })).toBe(true);
    expect(emojiPackHasPrivateContent({ ...pack, content: "My favourite cat emojis, free to use." })).toBe(false);
  });

  it("merges the payload into a view, never a second d", () => {
    const view = mergePrivatePackTags(pack, [["d", "other"], ["title", "Cats"]]);
    expect(view.tags).toEqual([["d", "pack-1"], ["title", "Cats"]]);
    expect(pack.tags).toEqual([["d", "pack-1"]]);
  });

  it("gives private packs a random identifier with nothing of the name", () => {
    const a = privatePackIdentifier();
    expect(a).toMatch(/^pack-[0-9a-f]{12}$/);
    expect(privatePackIdentifier()).not.toBe(a);
  });
});
