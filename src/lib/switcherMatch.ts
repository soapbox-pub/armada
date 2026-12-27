/**
 * Ranking for the quick switcher's cmdk list. cmdk's default scorer matches
 * any subsequence, so a DM's npub alias (58 bech32 characters) matched nearly
 * every query. This one matches the name or its words by prefix, aliases
 * more weakly, and keys only from their start. It orders rows within a group;
 * the groups keep the order the switcher renders them in.
 *
 * cmdk only hands its filter the item's `value` (re-scored when the value
 * changes, not when keywords do), so the kind, name and aliases travel in the
 * value itself: {@link switcherValue} packs them and {@link switcherScore} (the `filter` prop) reads them.
 */

export type SwitcherKind = "channel" | "recentChannel" | "space" | "dm" | "goto" | "message";

const SEP = "\u001f";
/** An npub/nprofile or a hex id: never matched in the middle. */
const KEY_LIKE = /^(?:n(?:pub|profile)1[0-9a-z]{20,}|[0-9a-f]{32,})$/i;

/** A space's last-open channel goes just above the space when the space's name matched. */
const RECENT_CHANNEL_BONUS = 0.05;
/** Message hits were already matched by the content search, which may match differently. */
const MESSAGE_SCORE = 0.3;

/**
 * The cmdk `value` for a switcher row. `name` is what the row shows; `aliases`
 * (the server of a channel, a DM's handles and keys) match more weakly. `key`
 * keeps the value unique.
 */
export function switcherValue(
  kind: SwitcherKind,
  name: string,
  aliases: string,
  key: string,
): string {
  return [kind, clean(name), clean(aliases), clean(key)].join(SEP);
}

function clean(text: string): string {
  return text.split(SEP).join(" ");
}

function normalize(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
}

function words(text: string): string[] {
  return normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * How well `needle` (normalized, non-empty) matches `text`: 1 exact, 0.9 a
 * prefix, 0.8 every query word starts a word of the text, 0.6 a substring, 0.
 */
function textScore(needle: string, needleWords: string[], text: string): number {
  const hay = normalize(text).trim();
  if (!hay) return 0;
  if (hay === needle) return 1;
  if (hay.startsWith(needle)) return 0.9;
  const hayWords = words(text);
  if (
    needleWords.length > 0 &&
    needleWords.every((w) => hayWords.some((h) => h.startsWith(w)))
  ) {
    return 0.8;
  }
  if (needle.length >= 3 && hay.includes(needle)) return 0.6;
  return 0;
}

/** Score of one row for `search`, 0 when it doesn't match. */
export function switcherScore(value: string, search: string): number {
  const [kind, name = "", aliases = "", key = ""] = value.split(SEP) as [
    SwitcherKind,
    string?,
    string?,
    string?,
  ];
  if (kind === "message") return MESSAGE_SCORE;

  const needle = normalize(search.trim()).replace(/^#/, "").trim();
  if (!needle) return 1;
  const needleWords = words(needle);

  const nameScore = textScore(needle, needleWords, name);
  // Aliases (a server, a handle, a NIP-05) rank below the name; keys among them
  // (an npub, a hex pubkey) match only from their start, as when one is pasted.
  let keyScore = needle.length >= 4 && normalize(key).startsWith(needle) ? 0.7 : 0;
  const plain: string[] = [];
  for (const alias of aliases.split(/\s+/)) {
    if (!KEY_LIKE.test(alias)) plain.push(alias);
    else if (needle.length >= 4 && normalize(alias).startsWith(needle)) keyScore = 0.7;
  }
  const wholeAlias = textScore(needle, needleWords, plain.join(" "));
  let aliasScore = wholeAlias;
  for (const alias of plain) aliasScore = Math.max(aliasScore, textScore(needle, needleWords, alias));

  let score = Math.max(nameScore, aliasScore * 0.7, keyScore);
  if (kind === "recentChannel" && wholeAlias > 0) {
    // The channel opening that server lands on goes just ahead of the server itself.
    score = Math.max(score, wholeAlias + RECENT_CHANNEL_BONUS);
  }
  return score;
}
