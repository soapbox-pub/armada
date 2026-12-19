/** The rumor tags coloured text and shared times ride, apart from the parser. */
export const COLOR_TAG = "color";
export const TIME_TAG = "time";

/** `tags` with their span tags replaced by `spanTags` (an edit's spans describe only its own text). */
export function withTextSpanTags(tags: readonly string[][], spanTags: readonly string[][]): string[][] {
  return [...tags.filter((t) => t[0] !== COLOR_TAG && t[0] !== TIME_TAG), ...spanTags];
}

/** Whether a tag is a colour or time span. */
export function isTextSpanTag(tag: readonly string[]): boolean {
  return tag[0] === COLOR_TAG || tag[0] === TIME_TAG;
}
