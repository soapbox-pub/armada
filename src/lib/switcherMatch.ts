/**
 * Ranking for the quick switcher (Ctrl/Cmd+K). How close the query is to a
 * row's name (exact, prefix, word prefix, substring, one typo), weighed by how
 * much of the name it covers, plus a small bias for what was opened or active
 * recently. Keys (npubs, hex ids) are never matched: in cmdk's default
 * subsequence scorer a DM's 58-character npub matched nearly every query.
 *
 * A row's kind, names and recency are packed into one string by
 * {@link switcherValue}, which doubles as its cmdk `value`, and read by
 * {@link switcherScore}.
 */

export type SwitcherKind = "channel" | "recentChannel" | "space" | "dm" | "goto";

const SEP = "\u001f";
/** An npub/nprofile or a hex id: never matched. */
const KEY_LIKE = /^(?:n(?:pub|profile|addr|event)1[0-9a-z]{20,}|[0-9a-f]{32,})$/i;

/** The most recency can add: below the gap between closeness tiers, so it orders close matches. */
const RECENCY_MAX = 0.08;
const RECENCY_HALF_LIFE_SECS = 3 * 86400;
/**
 * A space's last-open channel goes just above the space when the space's name
 * matched; more than recency can add, so the space's own visit can't overtake it.
 */
const RECENT_CHANNEL_BONUS = RECENCY_MAX + 0.01;
/** A channel's server is a weaker name for it than its own. */
const SPACE_ALIAS_WEIGHT = 0.7;

/**
 * The cmdk `value` for a switcher row. `name` is what the row shows; `aliases`
 * are other names for it (a DM's display names, handles and NIP-05s, or the
 * server a channel is in). `key` keeps the value unique. `recency` is the unix
 * time (seconds) it was last opened or active, 0 for never.
 */
export function switcherValue(
  kind: SwitcherKind,
  name: string,
  aliases: string,
  key: string,
  recency = 0,
): string {
  return [kind, clean(name), clean(aliases), clean(key), String(Math.floor(recency))].join(SEP);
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

/** Whether `a` and `b` are within one edit (insert, delete, substitute or swap). */
function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.slice(i + 1) === b.slice(i + 1)) return true; // substitute
  if (a.slice(i + 1) === b.slice(i)) return true; // delete from a
  if (a.slice(i) === b.slice(i + 1)) return true; // insert into a
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swap
}

/**
 * How close `needle` (normalized, non-empty) is to `text`, 0 for no match.
 * Tiers: exact 1; prefix 0.75–0.9; every query word starting a word 0.6–0.75;
 * substring 0.4–0.5; one typo off a word 0.35. Within a tier, the more of the
 * text the query covers, the closer.
 */
function closeness(needle: string, needleWords: string[], text: string): number {
  const hay = normalize(text).trim();
  if (!hay) return 0;
  if (hay === needle) return 1;
  const cover = needle.length / hay.length;
  if (hay.startsWith(needle)) return 0.75 + 0.15 * cover;
  const hayWords = words(text);
  if (needleWords.length > 0) {
    let covered = 0;
    let every = true;
    for (const w of needleWords) {
      const hit = hayWords.filter((h) => h.startsWith(w)).sort((a, b) => a.length - b.length)[0];
      if (!hit) {
        every = false;
        break;
      }
      covered += w.length / hit.length;
    }
    if (every) return 0.6 + 0.15 * (covered / needleWords.length);
  }
  if (needle.length >= 3 && hay.includes(needle)) return 0.4 + 0.1 * cover;
  if (needle.length >= 4 && hayWords.some((h) => h.length >= 4 && withinOneEdit(needle, h))) return 0.35;
  return 0;
}

/** Aliases that are names: drop keys, and keep only a NIP-05's local part. */
function nameAliases(aliases: string): string[] {
  const out: string[] = [];
  for (const token of aliases.split(/\s+/)) {
    if (!token || KEY_LIKE.test(token)) continue;
    const at = token.indexOf("@");
    if (at === -1) out.push(token);
    else if (at > 0 && token.slice(0, at) !== "_") out.push(token.slice(0, at));
  }
  return out;
}

/** The recency bias for a unix time, decaying by half every few days. */
function recencyBias(recency: number, now: number): number {
  if (!(recency > 0)) return 0;
  const age = Math.max(0, now - recency);
  return RECENCY_MAX * 0.5 ** (age / RECENCY_HALF_LIFE_SECS);
}

/**
 * Score of one row for `search`, 0 when it doesn't match. `now` is unix seconds.
 */
export function switcherScore(
  value: string,
  search: string,
  now: number = Date.now() / 1000,
): number {
  const [kind, name = "", aliases = "", , recencyText = "0"] = value.split(SEP) as [
    SwitcherKind,
    string?,
    string?,
    string?,
    string?,
  ];
  const needle = normalize(search.trim()).replace(/^[#@]/, "").trim();
  if (!needle) return 1;
  const needleWords = words(needle);

  const nameScore = KEY_LIKE.test(name.trim()) ? 0 : closeness(needle, needleWords, name);
  const names = nameAliases(aliases);
  const wholeAlias = names.length > 0 ? closeness(needle, needleWords, names.join(" ")) : 0;
  let aliasScore = wholeAlias;
  for (const alias of names) aliasScore = Math.max(aliasScore, closeness(needle, needleWords, alias));

  // A DM's aliases are its people's own names and handles; a channel's is its server.
  const aliasWeight = kind === "dm" || kind === "goto" ? 1 : SPACE_ALIAS_WEIGHT;
  const score = Math.max(nameScore, aliasScore * aliasWeight);
  const biased = score > 0 ? score + recencyBias(Number(recencyText), now) : 0;
  if (kind === "recentChannel" && wholeAlias > 0) {
    // The channel opening that server lands on goes just ahead of the server
    // itself, whatever either's recency, and no further.
    return Math.max(biased, wholeAlias + RECENT_CHANNEL_BONUS);
  }
  return biased;
}
