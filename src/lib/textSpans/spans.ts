/**
 * Coloured text and shared times, carried the way Vector carries them on the wire.
 *
 * A sender writes colour markup (`<rainbow>…</rainbow>`, `<gradient a b …>…</gradient>`,
 * `<color c>…</color>` or `<colour c>`, or Element's `<font color="…">`) and Discord's
 * `<t:UNIX:STYLE>` codes. At send the markup leaves the text, so any client reads it clean,
 * and each span rides a rumor tag whose offsets count code points of that text:
 *
 *   ["color", from, to, "solid" | "rainbow" | "gradient", "#rrggbb"…]   (1, 0 or 2–6 colours)
 *   ["time", from, to, unix, style]   covering exactly `timeFallback(unix)`
 *
 * A tag a reader doesn't fully understand is ignored whole, so the format can grow.
 */

import { getLocale } from "@/i18n/intl";
import { withoutCode } from "@/lib/markdown";

import { CSS_COLORS } from "./cssColors";
import { COLOR_TAG, TIME_TAG } from "./tags";

export { COLOR_TAG, TIME_TAG, isTextSpanTag, withTextSpanTags } from "./tags";

export type ColorEffect = "solid" | "rainbow" | "gradient";

/** A coloured run of the plain content, `from..to` in code points. Later spans paint over earlier ones. */
export interface ColorSpan {
  kind: "color";
  from: number;
  to: number;
  effect: ColorEffect;
  /** Lowercase `#rrggbb`: one for solid, none for rainbow, 2–6 for a gradient. */
  colors: string[];
}

/** A moment every reader sees in their own zone, over its fixed UTC text. */
export interface TimeSpan {
  kind: "time";
  from: number;
  to: number;
  unix: number;
  style: string;
}

export type TextSpan = ColorSpan | TimeSpan;

export const MAX_COLOR_SPANS = 64;
const MAX_TIME_SPANS = 64;
const MAX_STOPS = 6;
/** Discord's styles: t/T time, d/D date, f/F date and time (`f` by default), s/S short, R relative. */
export const TIME_STYLES = "tTdDfFsSR";
/** Years 0000–9999, so a fallback is always one fixed shape. */
const EARLIEST = -62167219200; // 0000-01-01T00:00:00Z
const LATEST = 253402300799; // 9999-12-31T23:59:59Z

export const COLOR_NAMES: ReadonlyMap<string, string> = new Map(Object.entries(CSS_COLORS));
/** Names offered first, as one-tap examples. */
export const CHIP_COLORS = ["red", "orange", "gold", "lime", "teal", "deepskyblue", "royalblue", "violet", "hotpink", "coral", "white", "silver"] as const;

const points = (s: string) => [...s].length;

/** The spelling offered: `colour` for English outside the US and its territories, else `color`. Both are read. */
export function colorWord(locale: string = getLocale()): "color" | "colour" {
  const [lang, region] = locale.split(/[-_]/);
  if (lang.toLowerCase() !== "en" || !region) return "color";
  return ["US", "PR", "PH", "GU", "VI", "AS", "MP", "UM", "LR"].includes(region.toUpperCase()) ? "color" : "colour";
}

/** A CSS colour name, `#rgb` or `#rrggbb`, as lowercase `#rrggbb`. */
export function colorHex(input: string): string | undefined {
  const s = input.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  return Object.hasOwn(CSS_COLORS, s) ? CSS_COLORS[s] : undefined;
}

// ---- markup ------------------------------------------------------------------------------

type Family = "rainbow" | "gradient" | "color" | "font";

const TAG_RE = /<(\/?)(rainbow|gradient|colou?r|font)(?=[\s=>])([^<>\n]*)>/gi;

/** What an opening tag's arguments describe, or undefined when they don't make a colour. */
function openSpec(family: Family, args: string): { effect: ColorEffect; colors: string[] } | undefined {
  const words = args.trim();
  switch (family) {
    case "rainbow":
      return words ? undefined : { effect: "rainbow", colors: [] };
    case "gradient": {
      const stops = words.split(/\s+/).map(colorHex);
      if (stops.length < 2 || stops.length > MAX_STOPS || stops.some((s) => !s)) return undefined;
      return { effect: "gradient", colors: stops as string[] };
    }
    case "color": {
      const hex = colorHex(words.replace(/^=\s*/, "").replace(/^(["'])(.*)\1$/, "$2"));
      return hex ? { effect: "solid", colors: [hex] } : undefined;
    }
    case "font": {
      // Element writes `data-mx-color`; plain HTML writes `color`. The first wins.
      const attr = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"']+))`, "i").exec(words);
      const m = attr("data-mx-color") ?? attr("color");
      const hex = m ? colorHex(m[1] ?? m[2] ?? m[3]) : undefined;
      return hex ? { effect: "solid", colors: [hex] } : undefined;
    }
  }
}

/** A matched pair of colour tags, in string indices of the source. */
export interface MarkupPair {
  open: [number, number];
  close: [number, number];
  effect: ColorEffect;
  colors: string[];
}

/**
 * Every matched pair of colour tags outside code, by where each opens. Tags pair like
 * brackets within their family; one without a partner, or one that doesn't describe a
 * colour, is left as the text it is.
 */
export function colorMarkupPairs(src: string): MarkupPair[] {
  if (!src.includes("<")) return [];
  // Code keeps its markup: scan a copy with code blanked out, at the same offsets.
  const scan = withoutCode(src);
  const open: Array<{ family: Family; at: [number, number]; spec: { effect: ColorEffect; colors: string[] } }> = [];
  const pairs: MarkupPair[] = [];
  for (const m of scan.matchAll(TAG_RE)) {
    const family = (m[2].toLowerCase().startsWith("colo") ? "color" : m[2].toLowerCase()) as Family;
    const at: [number, number] = [m.index, m.index + m[0].length];
    if (m[1]) {
      if (m[3].trim()) continue;
      const top = open[open.length - 1];
      if (top?.family === family) {
        open.pop();
        pairs.push({ open: top.at, close: at, ...top.spec });
      }
      continue;
    }
    const spec = openSpec(family, m[3]);
    if (spec) open.push({ family, at, spec });
  }
  return pairs.sort((a, b) => a.open[0] - b.open[0]);
}

/** What a colour picker applies: an effect and its colours as typed (names or `#hex`). */
export type ColorChoice = { effect: "solid"; color: string } | { effect: "rainbow" } | { effect: "gradient"; colors: readonly string[] };

/** The pair wrapping exactly `[s, e)` (its tags hug the range), if any. */
function pairAround(src: string, s: number, e: number): MarkupPair | undefined {
  return colorMarkupPairs(src).find((p) => p.open[1] === s && p.close[0] === e);
}

/** The colour on exactly the selection, if a pair of tags hugs it (whitespace trimmed). */
export function selectionColor(src: string, start: number, end: number): Pick<MarkupPair, "effect" | "colors"> | undefined {
  const [s, e] = trimRange(src, start, end);
  const p = pairAround(src, s, e);
  return p && { effect: p.effect, colors: p.colors };
}

function trimRange(src: string, start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(src[s])) s++;
  while (e > s && /\s/.test(src[e - 1])) e--;
  return [s, e];
}

/**
 * `src` with the selection coloured as markup, the new selection on the same text. A pair
 * already hugging the selection is replaced rather than nested, and `null` removes it.
 */
export function applyColor(
  src: string,
  start: number,
  end: number,
  choice: ColorChoice | null,
  word: "color" | "colour" = colorWord(),
): { text: string; start: number; end: number } {
  const [s, e] = trimRange(src, start, end);
  const pair = pairAround(src, s, e);
  const [from, to] = pair ? [pair.open[0], pair.close[1]] : [s, e];
  const body = src.slice(s, e);
  if (!choice) {
    if (!pair) return { text: src, start, end };
    return { text: src.slice(0, from) + body + src.slice(to), start: from, end: from + body.length };
  }
  const [open, close] = choice.effect === "rainbow" ? ["<rainbow>", "</rainbow>"]
    : choice.effect === "gradient" ? [`<gradient ${choice.colors.join(" ")}>`, "</gradient>"]
    : [`<${word} ${choice.color}>`, `</${word}>`];
  return {
    text: src.slice(0, from) + open + body + close + src.slice(to),
    start: from + open.length,
    end: from + open.length + body.length,
  };
}

/** The fixed UTC text a time travels as: `YYYY-MM-DD HH:MM UTC`, with `:SS` off the minute. */
export function timeFallback(unix: number): string | undefined {
  if (!Number.isInteger(unix) || unix < EARLIEST || unix > LATEST) return undefined;
  const iso = new Date(unix * 1000).toISOString();
  // `0000-01-01T00:00:00.000Z` .. `9999-12-31T23:59:59.000Z` in this range.
  const seconds = iso.slice(17, 19);
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}${seconds === "00" ? "" : `:${seconds}`} UTC`;
}

const TIME_RE = /<t:(-?\d{1,12})(?::([tTdDfFsSR]))?>/g;

/** Every valid `<t:UNIX>` / `<t:UNIX:STYLE>` outside code, in string indices. */
export function timeTokens(src: string): Array<{ at: number; end: number; unix: number; style: string }> {
  if (!src.includes("<t:")) return [];
  const scan = withoutCode(src);
  const out: Array<{ at: number; end: number; unix: number; style: string }> = [];
  for (const m of scan.matchAll(TIME_RE)) {
    const unix = Number(m[1]);
    if (timeFallback(unix) === undefined) continue;
    out.push({ at: m.index, end: m.index + m[0].length, unix, style: m[2] ?? "f" });
    if (out.length === MAX_TIME_SPANS) break;
  }
  return out;
}

/**
 * The markup taken out of `src` as a send does: paired colour tags removed, `<t:…>` codes
 * replaced by their UTC text, and the spans in code points of the result. Markup around
 * nothing but whitespace is left alone, so a send is never emptied by its own tags.
 */
export function extractTextSpans(src: string): { plain: string; spans: TextSpan[] } {
  const pairs = colorMarkupPairs(src);
  // Whatever the colour markup takes, a code it splits is no code.
  const taken = pairs.flatMap((p) => [p.open, p.close]);
  const times = timeTokens(src).filter((t) => !taken.some(([s, e]) => s < t.end && e > t.at));
  if (!pairs.length && !times.length) return { plain: src, spans: [] };

  type Cut = { at: number; end: number; text: string; time?: (typeof times)[number] };
  const cuts: Cut[] = [
    ...taken.map(([at, end]) => ({ at, end, text: "" })),
    ...times.map((t) => ({ at: t.at, end: t.end, text: timeFallback(t.unix)!, time: t })),
  ].sort((a, b) => a.at - b.at);

  // Code-point position in the plain text of each cut's start and end.
  const where = new Map<number, number>();
  let plain = "";
  let pos = 0;
  let count = 0;
  const spans: TextSpan[] = [];
  for (const cut of cuts) {
    const before = src.slice(pos, cut.at);
    plain += before;
    count += points(before);
    where.set(cut.at, count);
    if (cut.time) spans.push({ kind: "time", from: count, to: count + cut.text.length, unix: cut.time.unix, style: cut.time.style });
    plain += cut.text;
    count += cut.text.length;
    where.set(cut.end, count);
    pos = cut.end;
  }
  plain += src.slice(pos);
  if (!plain.trim()) return { plain: src, spans: [] };

  const colors: ColorSpan[] = [];
  for (const p of pairs) {
    const from = where.get(p.open[1])!;
    const to = where.get(p.close[0])!;
    if (from < to && colors.length < MAX_COLOR_SPANS) colors.push({ kind: "color", from, to, effect: p.effect, colors: p.colors });
  }
  return { plain, spans: [...colors, ...spans] };
}

/** `plain` trimmed, its spans moved with it: senders trim, and a span counted from the untrimmed start would miss. */
export function trimTextSpans({ plain, spans }: { plain: string; spans: readonly TextSpan[] }): { plain: string; spans: TextSpan[] } {
  const trimmed = plain.trim();
  if (trimmed === plain) return { plain, spans: [...spans] };
  const lead = points(plain) - points(plain.trimStart());
  const n = points(trimmed);
  const out: TextSpan[] = [];
  for (const s of spans) {
    const from = Math.max(0, s.from - lead);
    const to = Math.min(n, s.to - lead);
    // A time never covers whitespace, so trimming only moves it.
    if (from < to && (s.kind === "color" || to - from === s.to - s.from)) out.push({ ...s, from, to });
  }
  return { plain: trimmed, spans: out };
}

/** `content` with its spans written back as markup, for editing. Reads back as the same spans. */
export function restoreTextSpans(content: string, spans: readonly TextSpan[], word: "color" | "colour" = colorWord()): string {
  if (!spans.length) return content;
  const chars = [...content];
  const nameOf = new Map<string, string>();
  for (const [name, hex] of COLOR_NAMES) {
    const had = nameOf.get(hex);
    if (!had || name.length < had.length) nameOf.set(hex, name);
  }
  const label = (hex: string) => nameOf.get(hex) ?? hex;
  const times = spans.filter((s): s is TimeSpan => s.kind === "time" && chars.slice(s.from, s.to).join("") === timeFallback(s.unix));
  // A colour edge can't sit inside a code; it moves to the code's border.
  const outside = (p: number, end: boolean) => {
    const t = times.find((x) => p > x.from && p < x.to);
    return t ? (end ? t.to : t.from) : p;
  };
  type Insert = { at: number; close: boolean; width: number; i: number; text: string };
  const inserts: Insert[] = [];
  spans.forEach((s, i) => {
    if (s.kind !== "color") return;
    const from = outside(s.from, false);
    const to = outside(s.to, true);
    const open = s.effect === "rainbow" ? "<rainbow>"
      : s.effect === "gradient" ? `<gradient ${s.colors.map(label).join(" ")}>`
      : `<${word} ${label(s.colors[0])}>`;
    inserts.push({ at: from, close: false, width: to - from, i, text: open });
    inserts.push({ at: to, close: true, width: to - from, i, text: s.effect === "solid" ? `</${word}>` : `</${s.effect}>` });
  });
  // At one offset: closes before opens; the narrowest closes first and the widest opens first,
  // so nesting reads back as written.
  inserts.sort((a, b) =>
    a.at - b.at
    || Number(b.close) - Number(a.close)
    || (a.close ? a.width - b.width || b.i - a.i : b.width - a.width || a.i - b.i));
  let out = "";
  let k = 0;
  for (let i = 0; i <= chars.length; i++) {
    while (k < inserts.length && inserts[k].at === i) out += inserts[k++].text;
    const time = times.find((t) => t.from === i);
    if (time) {
      out += `<t:${time.unix}:${time.style}>`;
      i = time.to - 1;
      continue;
    }
    if (i < chars.length) out += chars[i];
  }
  return out;
}

// ---- tags -------------------------------------------------------------------------------

const INDEX = /^\d{1,10}$/;
const UNIX = /^-?\d{1,19}$/;

function readColor(tag: readonly string[], length: number): ColorSpan | undefined {
  const [, f, t, effect, ...colors] = tag;
  if (!INDEX.test(f ?? "") || !INDEX.test(t ?? "")) return undefined;
  const from = Number(f);
  const to = Number(t);
  if (!(from < to && to <= length)) return undefined;
  if (!colors.every((c) => /^#[0-9a-f]{6}$/.test(c))) return undefined;
  const ok = effect === "solid" ? colors.length === 1
    : effect === "rainbow" ? colors.length === 0
    : effect === "gradient" ? colors.length >= 2 && colors.length <= MAX_STOPS
    : false;
  return ok ? { kind: "color", from, to, effect: effect as ColorEffect, colors } : undefined;
}

function readTime(tag: readonly string[], chars: readonly string[]): TimeSpan | undefined {
  if (tag.length !== 5) return undefined;
  const [, f, t, u, style] = tag;
  if (!INDEX.test(f) || !INDEX.test(t) || !UNIX.test(u) || style.length !== 1 || !TIME_STYLES.includes(style)) return undefined;
  const from = Number(f);
  const to = Number(t);
  const unix = Number(u);
  const text = timeFallback(unix);
  if (text === undefined || to - from !== text.length || chars.slice(from, to).join("") !== text) return undefined;
  return { kind: "time", from, to, unix, style };
}

/**
 * The spans a rumor's tags carry, checked against its content. A tag that is malformed,
 * reaches past the content, carries anything unknown, or (for a time) covers other text
 * than its own fallback is ignored.
 */
export function readTextSpans(tags: readonly (readonly string[])[], content: string): TextSpan[] {
  if (!hasSpanTags(tags)) return [];
  const chars = [...content];
  const out: TextSpan[] = [];
  let colorCount = 0;
  const timeAt = new Set<number>();
  for (const tag of tags) {
    if (tag[0] === COLOR_TAG && colorCount < MAX_COLOR_SPANS) {
      const span = readColor(tag, chars.length);
      if (span) {
        out.push(span);
        colorCount++;
      }
    } else if (tag[0] === TIME_TAG && timeAt.size < MAX_TIME_SPANS) {
      const span = readTime(tag, chars);
      if (span && !timeAt.has(span.from)) {
        out.push(span);
        timeAt.add(span.from);
      }
    }
  }
  return out;
}

/** Whether `tags` hold any span tag at all (no content is read). */
export function hasSpanTags(tags: readonly (readonly string[])[]): boolean {
  return tags.some((t) => t[0] === COLOR_TAG || t[0] === TIME_TAG);
}

export function textSpanTags(spans: readonly TextSpan[]): string[][] {
  return spans.map((s) =>
    s.kind === "color"
      ? [COLOR_TAG, String(s.from), String(s.to), s.effect, ...s.colors]
      : [TIME_TAG, String(s.from), String(s.to), String(s.unix), s.style],
  );
}

export function sameTextSpans(a: readonly TextSpan[], b: readonly TextSpan[]): boolean {
  return JSON.stringify(textSpanTags(a)) === JSON.stringify(textSpanTags(b));
}

// ---- commands ---------------------------------------------------------------------------

export type ColorCommandName = "rainbow" | "gradient" | "color";

export type ColorCommand =
  | { name: ColorCommandName; prefixEnd: number; effect: ColorEffect; colors: string[] }
  | { name: ColorCommandName; error: "needsTwo" | "needsOne" | "needsText" };

/** A message starting `/rainbow`, `/gradient a b` or `/color c` (`/colour c`), or undefined. */
export function colorCommand(src: string): ColorCommand | undefined {
  const head = /^\/(rainbow|gradient|colou?r)(?=\s|$)/i.exec(src);
  if (!head) return undefined;
  const name: ColorCommandName = head[1].toLowerCase().startsWith("colo") ? "color" : (head[1].toLowerCase() as ColorCommandName);
  const wanted = name === "gradient" ? 2 : name === "color" ? 1 : 0;
  const args = /^((?:\s+\S+){0,2})/.exec(src.slice(head[0].length))![1];
  const words = args.trim() ? args.trim().split(/\s+/) : [];
  const colors = words.slice(0, wanted).map(colorHex);
  if (colors.length < wanted || colors.some((c) => !c)) return { name, error: name === "gradient" ? "needsTwo" : "needsOne" };
  // The text starts after the colour words and the whitespace that follows them.
  let at = head[0].length;
  for (let k = 0; k < wanted; k++) at = src.indexOf(words[k], at) + words[k].length;
  const gap = /^\s+/.exec(src.slice(at));
  if (!gap || !src.slice(at).trim()) return { name, error: "needsText" };
  return { name, prefixEnd: at + gap[0].length, effect: name === "color" ? "solid" : name, colors: colors as string[] };
}

/** A colour command written as the markup a send reads, or undefined. */
export function colorCommandToMarkup(src: string): string | undefined {
  const command = colorCommand(src);
  if (!command || "error" in command) return undefined;
  const body = src.slice(command.prefixEnd);
  const args = command.colors.map((c) => ` ${c}`).join("");
  // A fence must keep its own line, or it stops being one.
  const lead = /^\s*```/.test(body) ? "\n" : "";
  const tail = /```[^\n]*$/.test(body.split("\n").pop() ?? "") ? "\n" : "";
  return `<${command.name}${args}>${lead}${body}${tail}</${command.name}>`;
}

/** Colour suggestions for what's typed: the chip colours first, then names by prefix, then by substring, or a typed hex. */
export function colorChoices(query: string, limit = 12): Array<{ value: string; hex: string }> {
  const q = query.trim().toLowerCase();
  if (q.startsWith("#")) {
    const hex = colorHex(q);
    return hex ? [{ value: q, hex }] : [];
  }
  const chips = CHIP_COLORS as readonly string[];
  const rank = (name: string) => [name.startsWith(q) ? 0 : 1, chips.includes(name) ? 0 : 1, name.length, name] as const;
  const names = q ? [...COLOR_NAMES.keys()].filter((n) => n.includes(q)) : [...chips];
  return names
    .sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
      return 0;
    })
    .slice(0, limit)
    .map((value) => ({ value, hex: COLOR_NAMES.get(value)! }));
}
