/**
 * Painting a received message's colour spans and times.
 *
 * Each span's edges are written into the text as private-use code points before
 * `ChatContent` tokenizes it; markdown and the tokenizer carry them through as ordinary
 * characters, and the leaf renderer turns them back into span edges. An edge is placed
 * only where such a character can't change how the text parses (see `markTextSpans`).
 */

import { hslToRgb, parseHsl } from "@/lib/colorUtils";
import { withoutCode } from "@/lib/markdown";

import { MAX_COLOR_SPANS, timeFallback, type ColorSpan, type TextSpan, type TimeSpan } from "./spans";
import { CUSTOM_EMOJI_PATTERN } from "@/lib/shortcodePattern";

type Rgb = [number, number, number];

/** The theme a span's text reads against: its background and its own text colour. */
export interface TextInk {
  background: Rgb;
  text: Rgb;
  /** Stable identity for memo keys. */
  key: string;
}

export function inkOf(colors: { background: string; text: string }): TextInk {
  const rgb = (hsl: string): Rgb => {
    const { h, s, l } = parseHsl(hsl);
    return hslToRgb(h, s, l);
  };
  const background = rgb(colors.background);
  const text = rgb(colors.text);
  return { background, text, key: `${background}/${text}` };
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG AA for body text. */
export const MIN_CONTRAST = 4.5;

const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, k) => Math.round(v + (b[k] - v) * t)) as Rgb;

const floorMemo = new Map<string, string>();

/**
 * `rgb` as close to itself as reads on the theme: blended toward the theme's own text
 * colour by the least amount that reaches `MIN_CONTRAST` against its background (lighter
 * on a dark theme, darker on a light one). A theme whose text itself falls short ends there.
 */
export function readableColor(rgb: Rgb, ink: TextInk): string {
  const key = `${ink.key}|${rgb}`;
  const hit = floorMemo.get(key);
  if (hit) return hit;
  let best = rgb;
  if (contrast(rgb, ink.background) < MIN_CONTRAST) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 12; k++) {
      const mid = (lo + hi) / 2;
      if (contrast(mix(rgb, ink.text, mid), ink.background) >= MIN_CONTRAST) hi = mid;
      else lo = mid;
    }
    best = mix(rgb, ink.text, hi);
  }
  const css = `rgb(${best[0]}, ${best[1]}, ${best[2]})`;
  if (floorMemo.size >= 4096) floorMemo.clear();
  floorMemo.set(key, css);
  return css;
}

export function hexRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** At most this many distinct colours per span, so a long run paints as few elements. */
const SHADES = 96;

/** Where glyph `i` of `n` sits along a span, 0..1, in at most `SHADES` steps. */
function along(i: number, n: number): number {
  if (n <= 1) return 0;
  const t = i / (n - 1);
  return n > SHADES ? Math.round(t * (SHADES - 1)) / (SHADES - 1) : t;
}

/** A span's colour at `t` (0..1) along it, before the floor. */
export function colorAlong(span: Pick<ColorSpan, "effect" | "colors">, t: number): Rgb {
  if (span.effect === "solid") return hexRgb(span.colors[0]);
  // A full turn of hue, ending short of where it began.
  if (span.effect === "rainbow") return hslToRgb((t * 330) % 360, 90, 62);
  const stops = span.colors.map(hexRgb);
  const x = t * (stops.length - 1);
  const k = Math.min(stops.length - 2, Math.floor(x));
  return mix(stops[k], stops[k + 1], x - k);
}

/** Glyph `i` of a span's `n` painted glyphs → its colour on the theme. */
export function palette(span: Pick<ColorSpan, "effect" | "colors">, n: number, ink: TextInk): (i: number) => string {
  if (span.effect === "solid") {
    const c = readableColor(hexRgb(span.colors[0]), ink);
    return () => c;
  }
  return (i) => readableColor(colorAlong(span, along(i, n)), ink);
}

// ---- span edges in received text -------------------------------------------------------

const COLOR_OPEN = 0xf0000;
const COLOR_CLOSE = 0xf0100;
const TIME_OPEN = 0xf0200;
const TIME_CLOSE = 0xf0300;
export const SENTINEL = /[\u{F0000}-\u{F03FF}]/u;
export const SENTINELS = /[\u{F0000}-\u{F03FF}]/gu;

export type Edge = { type: "open" | "shut" | "timeOpen" | "timeShut"; span: number };

export function edgeOf(cp: number): Edge | undefined {
  const k = cp & 0xff;
  switch (cp & ~0xff) {
    case COLOR_OPEN: return { type: "open", span: k };
    case COLOR_CLOSE: return { type: "shut", span: k };
    case TIME_OPEN: return { type: "timeOpen", span: k };
    case TIME_CLOSE: return { type: "timeShut", span: k };
    default: return undefined;
  }
}

/** `text` without edge marks: for anything that reads the message rather than paints it. */
export function stripSentinels(text: string): string {
  return SENTINEL.test(text) ? text.replace(SENTINELS, "") : text;
}

/**
 * Runs the tokenizer reads as one thing, which an edge must neither enter nor touch (a mark
 * beside a URL joins it, one before a hashtag unmakes it): links, nostr references, emoji
 * shortcodes, hashtags, `<…>`, markdown links and payment/torrent URIs.
 */
const ATOMS = new RegExp(
  [
    // One level of nested brackets; no class admits its own opener, so no start rescans.
    String.raw`!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\([^()\n]*\)`,
    String.raw`<[^<>\s]+>`,
    String.raw`(?:https?|wss?|nsite):\/\/\S+`,
    String.raw`www\.\S+`,
    String.raw`(?:magnet|bitcoin|lightning):\S+`,
    String.raw`(?:nostr:)?(?:npub|nprofile|note|nevent|naddr)1[0-9a-z]+`,
    String.raw`(?:cashu[AB]|lnbc)[0-9A-Za-z_-]+`,
    CUSTOM_EMOJI_PATTERN,
    String.raw`#[\p{L}\p{N}_]+`,
    String.raw`@\S+`,
  ].join("|"),
  "gu",
);

/** A line that must keep its exact shape: a fence, a table row, a rule. */
const WHOLE_LINE = /^\s*(?:```|~~~)|^\s*\|.*\||^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
/** A line's block prefix: quotes, `>>>`, headings, subtext, list markers. */
const PREFIX = /^(?:\s*(?:>>>\s|>\s?|#{1,6}\s+|-#\s+|[-*+]\s+|\d{1,9}[.)]\s+))+/;
const DELIMITERS = "*_~|`";

/** For each string boundary 0..length, whether a mark can sit there without changing the parse. */
function safeBoundaries(text: string): boolean[] {
  const safe = new Array<boolean>(text.length + 1).fill(true);
  const block = (from: number, to: number) => {
    for (let i = from; i <= to; i++) safe[i] = false;
  };
  // Code, inline and fenced, is what `withoutCode` blanks: inside a run of blanks, from its
  // first blanked character to its last.
  const blanked = withoutCode(text);
  for (let i = 0; i < text.length;) {
    if (blanked[i] !== " " && blanked[i] !== "\n") {
      i++;
      continue;
    }
    let first = -1;
    let last = -1;
    for (; i < text.length && (blanked[i] === " " || blanked[i] === "\n"); i++) {
      if (blanked[i] === text[i]) continue;
      if (first < 0) first = i;
      last = i;
    }
    if (first >= 0) block(first + 1, last);
  }
  for (const m of text.matchAll(ATOMS)) block(m.index, m.index + m[0].length);
  let at = 0;
  let fenced = false;
  for (const line of text.split("\n")) {
    const end = at + line.length;
    const fence = /^\s*(?:```|~~~)/.test(line);
    if (fence || fenced || WHOLE_LINE.test(line)) block(at, end);
    if (fence) fenced = !fenced;
    const prefix = PREFIX.exec(line);
    if (prefix) block(at, at + prefix[0].length - 1);
    at = end + 1;
  }
  for (let i = 1; i <= text.length; i++) {
    // After a backslash the mark would be what's escaped.
    if (text[i - 1] === "\\") safe[i] = false;
    // Inside a delimiter run (`*|*`), the run would split in two.
    if (i < text.length && DELIMITERS.includes(text[i]) && text[i - 1] === text[i]) safe[i] = false;
  }
  return safe;
}

/** Marked text, and the spans its marks number: colour mark `i` is `colors[i]`, time mark `k` is `times[k]`. */
export interface MarkedText {
  text: string;
  colors: ColorSpan[];
  times: TimeSpan[];
}

/**
 * `text` with its spans' edges marked, or undefined when there is nothing to mark or the
 * text already holds such marks (it then renders unpainted). A colour edge moves inward to
 * the nearest safe boundary beside visible text, a start forward and an end back; a span
 * left with nothing between them is dropped. A time is marked exactly around its text.
 */
export function markTextSpans(text: string, spans: readonly TextSpan[]): MarkedText | undefined {
  if (SENTINEL.test(text)) return undefined;
  const chars = [...text];
  const times = spans
    .filter((s): s is TimeSpan => s.kind === "time" && chars.slice(s.from, s.to).join("") === timeFallback(s.unix))
    .slice(0, 0x100);
  const colors = spans.filter((s): s is ColorSpan => s.kind === "color" && s.to <= chars.length).slice(0, MAX_COLOR_SPANS);
  if (!colors.length && !times.length) return undefined;

  // Code-point offset ↔ string index.
  const index: number[] = [0];
  for (const c of chars) index.push(index[index.length - 1] + c.length);
  const pointAt = new Map(index.map((at, p) => [at, p]));

  const safe = safeBoundaries(text);
  // A time becomes a chip, so its text is an atom to colour edges too.
  for (const t of times) for (let i = index[t.from]; i <= index[t.to]; i++) safe[i] = false;
  // Where an edge may go: a safe boundary between code points, beside visible text (a start
  // before a glyph, an end after one). Nearest such boundary each way, found once.
  const n = text.length;
  const blankAt = (i: number) => i >= 0 && i < n && /\s/.test(text[i]);
  const nextStart = new Int32Array(n + 2).fill(n + 1);
  for (let i = n; i >= 0; i--) nextStart[i] = safe[i] && pointAt.has(i) && i < n && !blankAt(i) ? i : nextStart[i + 1];
  const prevEnd = new Int32Array(n + 1).fill(-1);
  for (let i = 0; i <= n; i++) prevEnd[i] = safe[i] && pointAt.has(i) && i > 0 && !blankAt(i - 1) ? i : i > 0 ? prevEnd[i - 1] : -1;

  const marks: Array<{ at: number; order: number; mark: string }> = [];
  colors.forEach((s, i) => {
    const from = nextStart[index[s.from]];
    const to = prevEnd[index[s.to]];
    if (to < 0 || from >= to) return;
    marks.push({ at: from, order: 3, mark: String.fromCodePoint(COLOR_OPEN + i) });
    marks.push({ at: to, order: 0, mark: String.fromCodePoint(COLOR_CLOSE + i) });
  });
  times.forEach((t, k) => {
    marks.push({ at: index[t.from], order: 2, mark: String.fromCodePoint(TIME_OPEN + k) });
    marks.push({ at: index[t.to], order: 1, mark: String.fromCodePoint(TIME_CLOSE + k) });
  });
  if (!marks.length) return undefined;
  // At one boundary, closes come before opens, so neighbouring spans never share a glyph.
  marks.sort((a, b) => a.at - b.at || a.order - b.order);
  let out = "";
  let last = 0;
  for (const m of marks) {
    out += text.slice(last, m.at) + m.mark;
    last = m.at;
  }
  return { text: out + text.slice(last), colors, times };
}
