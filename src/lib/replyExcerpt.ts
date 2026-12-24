/**
 * A reply quoting part of its parent: `["excerpt", text]` beside the NIP-C7 `q`,
 * the text as the parent rendered it. Foreign clients ignore the tag and show the
 * whole parent, as for any reply.
 */
export const EXCERPT_TAG = "excerpt";

/** Longest excerpt sent or shown, in UTF-16 units; a longer selection quotes the whole message. */
export const MAX_EXCERPT_LENGTH = 500;

export function normalizeExcerpt(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// Markdown's markers vanish from what a reader selects, so neither side keeps them.
const LINE_MARKERS = /^[^\S\n]*(?:(?:>[^\S\n]*)+|#{1,6}[^\S\n]+|[-+*][^\S\n]+(?:\[[ xX]\][^\S\n]+)?|\d+[.)][^\S\n]+)/gm;
const INLINE_MARKERS = /[*_~`|\\]/g;

function comparable(text: string): string {
  return normalizeExcerpt(text.replace(LINE_MARKERS, "").replace(INLINE_MARKERS, ""));
}

/** `content` before its first `||` and after its last: where no spoiler can be, as in `maybeInSpoiler`. */
function outsideSpoilers(content: string): string[] {
  const first = content.indexOf("||");
  const last = content.lastIndexOf("||");
  return first < last ? [content.slice(0, first), content.slice(last + 2)] : [content];
}

/**
 * Whether `excerpt` is text of `content` that no spoiler may hide. A reply line names the
 * parent's author beside its excerpt, so one the parent doesn't say (forged, or edited
 * away) isn't shown, nor one that would uncover a spoiler for everyone reading the reply.
 */
export function excerptIn(content: string, excerpt: string): boolean {
  const needle = comparable(excerpt);
  return needle.length > 0 && outsideSpoilers(content).some((part) => comparable(part).includes(needle));
}

/** The excerpt a reply carries, if well-formed. */
export function replyExcerptOf(ev: { tags: string[][] }): string | undefined {
  const tag = ev.tags.find(([name]) => name === EXCERPT_TAG);
  if (!tag || typeof tag[1] !== "string" || tag[1].length > MAX_EXCERPT_LENGTH) return undefined;
  return normalizeExcerpt(tag[1]) || undefined;
}

/** The excerpt to show above a reply: only while the parent still says it. */
export function shownExcerpt(reply: { tags: string[][] } | undefined, parentContent: string | undefined): string | undefined {
  const excerpt = reply && replyExcerptOf(reply);
  return excerpt && parentContent !== undefined && excerptIn(parentContent, excerpt) ? excerpt : undefined;
}

/**
 * The excerpt to send for a selection in `content`: none when nothing (or
 * everything) is selected, the text isn't the message's, or it is too long.
 */
export function excerptToSend(content: string, selected: string | undefined): string | undefined {
  if (!selected) return undefined;
  const excerpt = normalizeExcerpt(selected);
  if (!excerpt || excerpt.length > MAX_EXCERPT_LENGTH) return undefined;
  if (!excerptIn(content, excerpt) || comparable(excerpt) === comparable(content)) return undefined;
  return excerpt;
}
