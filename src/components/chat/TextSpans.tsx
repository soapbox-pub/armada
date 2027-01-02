import { Fragment, useEffect, useState, type ReactNode } from "react";

import { useTextInk } from "@/contexts/TextInkContext";
import { useIntl } from "@/i18n";
import { clockNowMs } from "@/lib/relayClock";
import { CUSTOM_EMOJI_REGEX } from "@/lib/shortcodePattern";
import { edgeOf, palette, SENTINELS, type MarkedText, type TextInk } from "@/lib/textSpans/paint";
import { timeFallback, timeTokens } from "@/lib/textSpans/spans";
import { formatSharedTime, sharedTimeTitle } from "@/lib/textSpans/timeFormat";

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;
const splitGlyphs = (text: string) => (graphemes ? Array.from(graphemes.segment(text), (g) => g.segment) : [...text]);
const visible = (glyph: string) => /\S/.test(glyph);

type Part =
  | { kind: "text"; text: string }
  | { kind: "glyphs"; text: string; span: number; start: number }
  | { kind: "time"; unix: number; style: string };

/**
 * One message's span painting. `ChatContent` hands it each text leaf in document order
 * during its render; edge marks open and close spans as they pass, and each span learns
 * how many glyphs it paints. The leaves' painted runs render after, once every span's
 * length is known, so a gradient spreads over the whole span however markdown split it.
 */
export class SpanPainter {
  private open: number[] = [];
  private firstGlyph = new Map<number, number>();
  private glyphCount = new Map<number, number>();
  private time: number | undefined;
  /** Painted glyphs passed so far, across the message. */
  private seen = 0;
  /** Raw `<t:…>` codes left to chip: as many as a message's own times may be. */
  private rawTimes = 64;
  private palettes = new Map<string, (i: number) => string>();

  constructor(
    /** The marks `markTextSpans` wrote, or undefined: only marks it wrote are read, never the sender's. */
    private readonly marked: Pick<MarkedText, "colors" | "times"> | undefined,
    /** Off while a search highlight is shown: it keeps its own look. */
    private readonly paint: boolean,
    /** Custom emoji drawn as images: never painted or counted. */
    private readonly emojiMap: ReadonlyMap<string, string>,
    private readonly plain: (text: string) => ReactNode,
  ) {}

  /** A leaf's nodes; a spoiler's leaf keeps its look but still passes its edges. */
  leaf(text: string, spoiler = false): ReactNode {
    const parts: Part[] = [];
    let from = 0;
    // `markTextSpans` refuses text already holding marks, so any here are its own.
    for (const m of this.marked ? text.matchAll(SENTINELS) : []) {
      this.piece(text.slice(from, m.index), spoiler, parts);
      from = m.index + m[0].length;
      this.edge(m[0].codePointAt(0)!, parts);
    }
    this.piece(text.slice(from), spoiler, parts);
    if (parts.length === 1 && parts[0].kind === "text") return this.plain(parts[0].text);
    return parts.map((p, i) =>
      p.kind === "text" ? <Fragment key={i}>{this.plain(p.text)}</Fragment>
        : p.kind === "time" ? <TimeChip key={i} unix={p.unix} style={p.style} />
        : <PaintedGlyphs key={i} painter={this} text={p.text} span={p.span} start={p.start} />,
    );
  }

  private edge(cp: number, parts: Part[]) {
    const edge = edgeOf(cp);
    if (!edge) return;
    if (edge.type === "open") this.open.push(edge.span);
    else if (edge.type === "shut") this.open = this.open.filter((s) => s !== edge.span);
    else if (edge.type === "timeOpen") this.time = edge.span;
    else if (this.time === edge.span) {
      const t = this.marked?.times[edge.span];
      if (t) parts.push({ kind: "time", unix: t.unix, style: t.style });
      this.time = undefined;
    }
  }

  private piece(text: string, spoiler: boolean, parts: Part[]) {
    // A time's own text is replaced by its chip.
    if (!text || this.time !== undefined) return;
    if (!this.paint || spoiler || !this.open.length) {
      this.codes(text, parts);
      return;
    }
    // The innermost (latest) open span paints; every open span counts the glyphs.
    const span = Math.max(...this.open);
    let from = 0;
    for (const m of text.matchAll(CUSTOM_EMOJI_REGEX)) {
      if (!this.emojiMap.has(m[0].slice(1, -1))) continue;
      this.glyphs(text.slice(from, m.index), span, parts);
      parts.push({ kind: "text", text: m[0] });
      from = m.index + m[0].length;
    }
    this.glyphs(text.slice(from), span, parts);
  }

  private glyphs(text: string, span: number, parts: Part[]) {
    if (!text) return;
    const n = splitGlyphs(text).filter(visible).length;
    const start = this.seen;
    this.seen += n;
    for (const s of this.open) {
      if (!this.firstGlyph.has(s)) this.firstGlyph.set(s, start);
      this.glyphCount.set(s, this.seen - this.firstGlyph.get(s)!);
    }
    parts.push({ kind: "glyphs", text, span, start });
  }

  /** `<t:…>` codes a sender's client left in the text still read as times. */
  private codes(text: string, parts: Part[]) {
    let from = 0;
    for (const t of this.rawTimes > 0 ? timeTokens(text) : []) {
      if (this.rawTimes-- <= 0) break;
      if (t.at > from) parts.push({ kind: "text", text: text.slice(from, t.at) });
      parts.push({ kind: "time", unix: t.unix, style: t.style });
      from = t.end;
    }
    if (from < text.length) parts.push({ kind: "text", text: text.slice(from) });
  }

  /** The colour of the message's glyph number `glyph` in `span`. */
  colorOf(span: number, glyph: number, ink: TextInk): string | undefined {
    const s = this.marked?.colors[span];
    const first = this.firstGlyph.get(span);
    if (!s || first === undefined) return undefined;
    const key = `${span} ${ink.key}`;
    let at = this.palettes.get(key);
    if (!at) {
      at = palette(s, this.glyphCount.get(span) ?? 0, ink);
      this.palettes.set(key, at);
    }
    return at(glyph - first);
  }
}

/** A run of painted text: neighbouring glyphs of one colour share an element, blanks ride along. */
function PaintedGlyphs({ painter, text, span, start }: { painter: SpanPainter; text: string; span: number; start: number }) {
  const ink = useTextInk();
  const runs: Array<{ color?: string; text: string }> = [];
  let glyph = start;
  for (const g of splitGlyphs(text)) {
    const last = runs[runs.length - 1];
    const color = visible(g) ? painter.colorOf(span, glyph++, ink) : last?.color;
    if (last && last.color === color) last.text += g;
    else runs.push({ color, text: g });
  }
  return <>{runs.map((r, i) => (r.color ? <span key={i} style={{ color: r.color }}>{r.text}</span> : r.text))}</>;
}

/** Seconds until a relative time's wording can next change. */
function nextChange(unix: number, now: number): number {
  const away = Math.abs(unix - now);
  if (away < 60) return 1;
  if (away < 3600) return 60 - (away % 60) || 60;
  return 60;
}

/** A time each reader sees in their own zone and locale; other clients show its UTC text. */
export function TimeChip({ unix, style }: { unix: number; style: string }) {
  const { locale } = useIntl();
  const [now, setNow] = useState(() => Math.floor(clockNowMs() / 1000));
  useEffect(() => {
    if (style !== "R") return;
    const timer = setTimeout(() => setNow(Math.floor(clockNowMs() / 1000)), nextChange(unix, now) * 1000);
    return () => clearTimeout(timer);
  }, [style, unix, now]);
  if (timeFallback(unix) === undefined) return null;
  return (
    <time
      dateTime={new Date(unix * 1000).toISOString()}
      title={sharedTimeTitle(unix, now, locale)}
      className="rounded-sm bg-foreground/10 px-1 font-medium"
    >
      {formatSharedTime(unix, style, now, locale)}
    </time>
  );
}
