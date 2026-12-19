import { describe, expect, it } from "vitest";

import { customEmojiReactionTags, tallyReactions } from "@/hooks/useReactions";
import type { NostrRumor } from "@/lib/nostrRumor";

describe("customEmojiReactionTags", () => {
  it("emits an emoji tag for a :shortcode: with a url", () => {
    expect(customEmojiReactionTags(":pepe:", "https://e/pepe.png")).toEqual([
      ["emoji", "pepe", "https://e/pepe.png"],
    ]);
  });

  it("returns no tags for a unicode/native reaction", () => {
    expect(customEmojiReactionTags("👍")).toEqual([]);
    expect(customEmojiReactionTags("+")).toEqual([]);
  });

  it("returns no tags for a :shortcode: without a url", () => {
    expect(customEmojiReactionTags(":pepe:")).toEqual([]);
  });

  it("returns no tags when content isn't shortcode-delimited", () => {
    expect(customEmojiReactionTags("pepe", "https://e/pepe.png")).toEqual([]);
  });
});

describe("tallying reactions by image", () => {
  const reaction = (pubkey: string, content: string, tags: string[][] = []) =>
    ({ id: `${pubkey}${content}${tags.flat().join()}`, pubkey, kind: 7, content, created_at: 1, tags }) as NostrRumor;
  const party = (pubkey: string, url: string) => reaction(pubkey, ":party:", [["emoji", "party", url]]);

  it("counts two images of one shortcode as two chips, each still that shortcode", () => {
    const tallies = tallyReactions([party("a", "https://x/1.png"), party("b", "https://x/2.png"), party("c", "https://x/1.png"), reaction("d", "🔥")], "a", new Set());
    const parties = tallies.filter((t) => t.key === ":party:");
    expect(parties.map((t) => [t.url, t.count, t.mine])).toEqual([["https://x/1.png", 2, true], ["https://x/2.png", 1, false]]);
    expect(new Set(tallies.map((t) => t.id)).size).toBe(3);
  });

  it("takes a reaction's image from the tag naming its own shortcode (NIP-30)", () => {
    const [tally] = tallyReactions([reaction("a", ":party:", [["emoji", "other", "https://x/other.png"], ["emoji", "party", "https://x/1.png"]])], undefined, new Set());
    expect(tally.url).toBe("https://x/1.png");
  });

  it("never counts a reaction whose text spells another chip toward it", () => {
    const spelled = [JSON.stringify([":party:", "url", "https://x/1.png"]), JSON.stringify([":party:", "ox", "https://x/1.png"])];
    const tallies = tallyReactions([party("a", "https://x/1.png"), ...spelled.map((c, i) => reaction(`b${i}`, c))], undefined, new Set());
    expect(tallies.find((t) => t.key === ":party:")?.pubkeys).toEqual(["a"]);
    expect(tallies.map((t) => t.key).sort()).toEqual([":party:", ...spelled].sort());
    expect(new Set(tallies.map((t) => t.id)).size).toBe(3);
  });
});
