import { describe, expect, it } from "vitest";

import { rememberSealedEmoji } from "@/concord/lib/sealedEmoji";
import { reactionGroup, type ReactionTally } from "@/hooks/useReactions";
import { findTally, toggleInput } from "@/lib/reactionToggle";

const tally = (url: string | undefined, mineEventId?: string, count = 1): ReactionTally => ({
  key: ":party:",
  id: reactionGroup(":party:", { url }),
  url,
  count,
  pubkeys: ["f".repeat(64)],
  mine: mineEventId !== undefined,
  mineEventId,
});

describe("toggling a reaction one shortcode draws with more than one image", () => {
  it("retracts the reaction on the chip of the image named, not another of the same shortcode", () => {
    const tallies = [tally("https://x/1.png"), tally("https://x/2.png", "mine")];
    expect(toggleInput(":party:", "https://x/2.png", tallies).mineEventId).toBe("mine");
    const other = toggleInput(":party:", "https://x/1.png", tallies);
    expect(other.mineEventId).toBeUndefined();
    expect(other.emojiUrl).toBe("https://x/1.png");
  });

  it("retracts from a chip showing another reactor's copy of the same community emoji", () => {
    const chip: ReactionTally = { ...tally("https://x/copy-1.png", "mine"), pubkeys: ["e".repeat(64), "f".repeat(64)], count: 2, urls: ["https://x/copy-1.png", "https://x/copy-2.png"] };
    expect(toggleInput(":party:", "https://x/copy-2.png", [chip]).mineEventId).toBe("mine");
  });

  it("never takes a chip with no image for one with an image, though it leads", () => {
    const tallies = [tally(undefined, undefined, 5), tally("https://x/1.png", "mine")];
    expect(findTally(tallies, ":party:", "https://x/1.png")?.mineEventId).toBe("mine");
    expect(findTally([tally(undefined, "bare")], ":party:", "https://x/1.png")).toBeUndefined();
  });

  it("takes only a chip with no image for a reaction named with none, the user's own first", () => {
    expect(findTally([tally(undefined), tally(undefined, "mine")], ":party:", undefined)?.mineEventId).toBe("mine");
    expect(findTally([tally("https://x/1.png", "mine")], ":party:", undefined)).toBeUndefined();
  });

  it("finds a community emoji picked from an Emoji Set by its ox, whichever copy the chip's reactors sent", () => {
    const hash = "9".repeat(64);
    const setUrl = "https://blossom.example/set-copy";
    rememberSealedEmoji([{ shortcode: "party", pointer: { url: setUrl, key: "a".repeat(64), nonce: "b".repeat(32), hash }, m: "image/png" }]);
    const chip: ReactionTally = { ...tally("https://blossom.example/old-copy", "mine"), id: reactionGroup(":party:", { ox: hash }), urls: ["https://blossom.example/old-copy"] };
    expect(toggleInput(":party:", setUrl, [tally("https://x/1.png"), chip]).mineEventId).toBe("mine");
  });
});
