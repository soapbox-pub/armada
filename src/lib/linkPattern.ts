/**
 * A link token as the message renderer reads one: a scheme URL, or a bare
 * `domain.tld/path`. Repetitions are BOUNDED (DNS limits) to keep the scan linear
 * on attacker-controlled content. `<`, `>`, `|` and `"` are never literal in a URL
 * (RFC 3986), so `<https://…>`, `||https://…||` and a quoted URL end at them.
 * Use with the `i` flag. No capture groups, so it can sit inside a larger alternation.
 */
export const LINK_TOKEN_PATTERN =
  "(?:(?:https?|wss?):\\/\\/|(?:[\\w-]{1,63}\\.){1,10}[a-z]{2,24}\\/)[^\\s<>|\"]+";

/** A markdown style's marks, the longer of two first. */
const STYLE_MARKS = ["**", "__", "~~", "*", "_"];
/** One of them where it can open or close; a lone `*` or `_` only at a word's edge, `_` being no letter of one. */
const STYLE_MARK_RE = /\*\*|__|~~|(?<![^\W_])[*_](?!\s)|(?<!\s)[*_](?![^\W_])/g;

/** Flips in `open` the styles `text` opens and closes, for {@link linkAddress}. */
export function trackStyles(open: Set<string>, text: string): void {
  for (const [mark] of text.matchAll(STYLE_MARK_RE)) {
    if (!open.delete(mark)) open.add(mark);
  }
}

/** A `magnet:`, `nsite:` or payment URI, which runs on to the next space, without the punctuation after it. */
export function withoutTrailingPunctuation(uri: string): string {
  let end = uri.length;
  while (end > 0 && ".,;:!?)]\"'".includes(uri[end - 1])) end--;
  return uri.slice(0, end);
}

/** Without the punctuation after it, but for a `)` that balances one in it (`/wiki/Ditto_(Pokémon)`). */
function withoutPunctuation(url: string): string {
  let end = url.length;
  while (end > 0 && ".,;:!?)]".includes(url[end - 1])) end--;
  let unclosed = 0;
  for (let i = 0; i < end; i++) unclosed += url[i] === "(" ? 1 : url[i] === ")" ? -1 : 0;
  while (url[end] === ")" && unclosed-- > 0) end++;
  return end > 10 ? url.slice(0, end) : url;
}

/**
 * The address in a link token, which runs on to the next space: no punctuation
 * after it, and no mark closing a style that is `open` before it (`**https://…**`).
 */
export function linkAddress(token: string, open: ReadonlySet<string>): string {
  const left = new Set(open);
  let url = withoutPunctuation(token);
  for (;;) {
    const mark = STYLE_MARKS.find((mark) => left.has(mark) && url.endsWith(mark));
    if (!mark) return url;
    left.delete(mark);
    url = withoutPunctuation(url.slice(0, -mark.length));
  }
}
