import { sealedEmojiFor } from "@/concord/lib/sealedEmoji";
import { reactionGroup, type ReactInput, type ReactionTally } from "@/hooks/useReactions";

/** Quick-reaction slots on the desktop hover toolbar. */
export const QUICK_SLOTS_POINTER = 3;

/** Quick-reaction slots atop the right-click menu (its width, beside the picker button). */
export const QUICK_SLOTS_MENU = 5;

/** Quick-reaction slots in the touch action sheet (a full row, so more than desktop). */
export const QUICK_SLOTS_SHEET = 6;

/** Reactions that can be pinned: the longest row, which every shorter one is a prefix of. */
export const MAX_QUICK_REACTIONS = QUICK_SLOTS_SHEET;

/**
 * Publish input for reacting with `key` drawn by `url`. Always a toggle: the user's
 * reaction in that chip ({@link findTally}) is retracted instead of publishing a
 * duplicate kind 7.
 */
export function toggleInput(
  key: string,
  url: string | undefined,
  tallies: ReactionTally[],
): ReactInput {
  const existing = findTally(tallies, key, url);
  return {
    key,
    content: key === "👍" ? "+" : key,
    emojiUrl: url,
    mineEventId: existing?.mine ? existing.mineEventId : undefined,
  };
}

/**
 * The chip for reacting with `key` drawn by `url`, the user's own first: the chip
 * showing that image, as another image's chip is another reaction (`reactionGroup`).
 * A community emoji's chip holds each reactor's own copy, any of which it may show, and
 * is found by its `ox` too where the URL is one of the user's Emoji Sets. With no image,
 * only a chip with none.
 */
export function findTally(tallies: readonly ReactionTally[], key: string, url: string | undefined): ReactionTally | undefined {
  const ox = sealedEmojiFor(url)?.pointer.hash;
  const group = ox ? reactionGroup(key, { ox }) : undefined;
  const chips = tallies.filter((t) => t.key === key && (url ? t.url === url || t.urls?.includes(url) === true || (group !== undefined && t.id === group) : !t.url));
  return chips.find((t) => t.mine) ?? chips[0];
}
