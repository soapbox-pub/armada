import { describe, expect, it } from "vitest";

import { foldControlState } from "@/concord/lib/control";
import { emojiLocator } from "@/concord/lib/derive";
import type { ParsedEdition } from "@/concord/lib/edition";
import { parseEmojiSetContent } from "@/concord/lib/emojiSet";
import { Permissions } from "@/concord/lib/roles";
import { VSK_EMOJI } from "@/concord/lib/roster";
import { hexKey, rankedCommunity } from "@/test/concordEditions";

const content = JSON.stringify({
  set: { url: "https://blossom.example/list", key: "a".repeat(64), nonce: "b".repeat(32), hash: "c".repeat(64) },
});

describe("Emoji Set fold (CORD-04 §11)", () => {
  const { c, admin, base, grant } = rankedCommunity(Permissions.MANAGE_EMOJI);
  const eid = emojiLocator(c.id);
  const fold = (...editions: ParsedEdition[]) => foldControlState([...base, ...editions], c.id, c.owner);

  it("folds a MANAGE_EMOJI holder's cited edition", () => {
    expect(fold(c.edition({ vsk: VSK_EMOJI, eid, content, author: admin, cite: grant })).emojiSet).toEqual({ content, author: admin });
  });

  it("folds the owner's without a citation", () => {
    expect(fold(c.edition({ vsk: VSK_EMOJI, eid, content, author: c.owner })).emojiSet).toEqual({ content, author: c.owner });
  });

  it.each([
    ["uncited (§5)", () => c.edition({ vsk: VSK_EMOJI, eid, content, author: admin })],
    ["unmarked (§1)", () => c.edition({ vsk: VSK_EMOJI, eid, content, author: admin, cite: grant, marked: false })],
    ["signed without the bit", () => c.edition({ vsk: VSK_EMOJI, eid, content, author: hexKey() })],
    ["at another coordinate", () => c.edition({ vsk: VSK_EMOJI, eid: hexKey(), content, author: c.owner })],
  ])("refuses an edition %s", (_why, make) => {
    expect(fold(make()).emojiSet).toBeNull();
  });

  it("carries a malformed head verbatim, which reads as an empty set", () => {
    const folded = fold(c.edition({ vsk: VSK_EMOJI, eid, content: "[1]", author: c.owner }));
    expect(folded.emojiSet?.content).toBe("[1]");
    expect(parseEmojiSetContent(folded.emojiSet!.content).set).toBeUndefined();
  });

  it("keeps a Channel edition off the emoji coordinate (CORD-03 §2)", () => {
    const squat = c.edition({ vsk: "2", eid, content: { name: "emoji", private: false }, author: c.owner });
    expect([...fold(squat).channels.values()].filter((ch) => !ch.deleted)).toEqual([]);
  });
});
