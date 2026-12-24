/**
 * Discord-flavored markdown parsing for chat (rendering: `components/chat/Markdown.tsx`).
 * Document mode (git content) adds heading levels 4–6.
 * Blocks are split BEFORE the URL/nostr tokenizer so code isn't linkified.
 */

import { parse as parseDomain } from "tldts";

/** A top-level block of message content. */
export type MdBlock =
  | { type: "code"; lang?: string; code: string }
  | { type: "quote"; blocks: MdBlock[] }
  | { type: "heading"; level: number; text: string }
  | { type: "subtext"; text: string }
  | MdList
  | MdTable
  | { type: "rule" }
  | { type: "text"; text: string };

/**
 * A list. `children[i]`, when present, is the list nested under `items[i]`;
 * the array is left out entirely when nothing is nested.
 */
export interface MdList {
  type: "list";
  ordered: boolean;
  start: number;
  items: string[];
  children?: (MdList | undefined)[];
}

/**
 * The indent an ordered list needs for its widest marker ("12. "). Outside
 * markers sit in this padding and the message body clips overflow. `ch` is the
 * digit width, and a monospace theme font gives the "." and the space one each.
 */
export function orderedListIndent(list: { start: number; items: readonly unknown[] }): { paddingInlineStart: string } {
  const last = list.start + Math.max(list.items.length - 1, 0);
  const digits = Math.max(String(list.start).length, String(last).length);
  return { paddingInlineStart: `calc(${digits + 2}ch + 0.25em)` };
}

export type MdAlign = "left" | "center" | "right" | undefined;

/** A GFM table; every row has exactly `header.length` cells. */
export interface MdTable {
  type: "table";
  align: MdAlign[];
  header: string[];
  rows: string[][];
}

export type InlineCodeSegment = { code: boolean; value: string };

export type InlineFormat = "strong" | "em" | "u" | "s" | "spoiler";

/** Inline AST; `A` is the opaque atom type of `parseInlineRun` (none for plain text). */
export type InlineNode<A = never> =
  | { type: "text"; value: string }
  | ([A] extends [never] ? never : { type: "atom"; atom: A })
  | { type: InlineFormat; children: InlineNode<A>[] };

/**
 * Fenced code block (closing fence required): ```lang\n … ``` anywhere, or a
 * `~~~` fence on lines of its own, so inline `~~strike~~` can't open one. A
 * language needs its newline, so ```https://…``` keeps its scheme.
 */
const FENCES = { "`": /```(?:([\w+-]*)\n)?([\s\S]*?)```/y, "~": /~~~([\w+-]*)\n((?:[\s\S]*?\n)?)~~~(?![^\n])/y };
const FENCE_OPEN_RE = /```|(?<![^\n])~~~(?=[\w+-]*\n)/g;

/** The fences in `src`, as matches of their language and code. */
function matchFences(src: string): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  // Where one can't be closed neither can a later one, so only the first reads to the end.
  const closable = { "`": true, "~": true };
  FENCE_OPEN_RE.lastIndex = 0;
  for (let open = FENCE_OPEN_RE.exec(src); open; open = FENCE_OPEN_RE.exec(src)) {
    const mark = open[0][0] as keyof typeof FENCES;
    const re = FENCES[mark];
    re.lastIndex = open.index;
    const fence = closable[mark] ? re.exec(src) : null;
    closable[mark] = fence !== null;
    if (fence) out.push(fence);
    FENCE_OPEN_RE.lastIndex = fence ? re.lastIndex : open.index + 1;
  }
  return out;
}

/**
 * A quote line: `> text` (or a bare `>`), Discord-style. The space is required
 * (after any `>>` nesting run) so emoticons like `>:D` stay literal.
 */
const QUOTE_LINE_RE = /^>(?=>*(?:[ \t]|$))/;
const QUOTE_MARKER_RE = /^>[ \t]?/;
/** Discord's `>>> `: everything from this line to the end of the message is quoted. */
const REST_QUOTE_RE = /(?<![^\n])>>>(?:[ \t]|$|(?=\n))[ \t]*/g;
/** Deeper `>` nesting stays literal, bounding the recursion. */
const MAX_QUOTE_DEPTH = 8;

/**
 * Split text into top-level blocks: fenced code, quotes (whose content is itself
 * split into blocks), headings, `-#` subtext, lists, GFM tables, thematic breaks, and plain text.
 * Chat headings stop at level 3; `document` allows 4–6.
 */
export function splitMarkdownBlocks(src: string, document = false): MdBlock[] {
  return splitBlocks(src, document, 0, { cells: TABLE_MAX_CELLS });
}

/**
 * Table cells left to a whole message. Short rows are padded to the header, so
 * without it `|` lines under a wide header would cost a cell per byte or more.
 */
type TableBudget = { cells: number };

function splitBlocks(src: string, document: boolean, depth: number, budget: TableBudget): MdBlock[] {
  if (depth === 0) {
    const fences = matchFences(src).map((m) => [m.index, m.index + m[0].length]);
    for (const m of src.matchAll(REST_QUOTE_RE)) {
      const at = m.index;
      if (fences.some(([s, e]) => at >= s && at < e)) continue;
      const before = at > 0 ? splitFencedBlocks(src.slice(0, at), document, depth, budget) : [];
      return [...before, { type: "quote", blocks: splitBlocks(src.slice(at + m[0].length), document, 1, budget) }];
    }
  }
  return splitFencedBlocks(src, document, depth, budget);
}

function splitFencedBlocks(src: string, document: boolean, depth: number, budget: TableBudget): MdBlock[] {
  const blocks: MdBlock[] = [];
  let last = 0;
  for (const m of matchFences(src)) {
    if (m.index > last) blocks.push(...splitQuoteBlocks(src.slice(last, m.index), document, depth, budget));
    const lang = m[1];
    const code = m[2].replace(/\n$/, "");
    if (code.trim() !== "") {
      blocks.push({ type: "code", lang: lang || undefined, code });
    } else {
      // An empty fence is almost certainly not intentional code — keep it literal.
      blocks.push({ type: "text", text: m[0] });
    }
    last = m.index + m[0].length;
  }
  if (last < src.length) blocks.push(...splitQuoteBlocks(src.slice(last), document, depth, budget));
  return blocks;
}

function splitQuoteBlocks(src: string, document: boolean, depth: number, budget: TableBudget): MdBlock[] {
  const blocks: MdBlock[] = [];
  const lines = src.split("\n");
  let textLines: string[] = [];
  let quoteLines: string[] | null = null;

  const flushText = () => {
    if (textLines.length > 0) {
      const text = textLines.join("\n");
      if (text !== "") blocks.push(...splitHeadingListBlocks(text, document, budget));
      textLines = [];
    }
  };
  const flushQuote = () => {
    if (quoteLines) {
      const text = quoteLines.join("\n");
      blocks.push({
        type: "quote",
        blocks: depth < MAX_QUOTE_DEPTH ? splitBlocks(text, document, depth + 1, budget) : [{ type: "text", text }],
      });
      quoteLines = null;
    }
  };

  for (const line of lines) {
    if (QUOTE_LINE_RE.test(line)) {
      flushText();
      (quoteLines ??= []).push(line.replace(QUOTE_MARKER_RE, ""));
    } else {
      flushQuote();
      textLines.push(line);
    }
  }
  flushText();
  flushQuote();
  return blocks;
}

// These end in `\s+(\S.*|.)$` rather than `\s+(.+)$`, which reads a long run of spaces
// again from each of them when the line doesn't match after all.
/** ATX heading: `## text` (1-6 hashes, space required so `#hashtag` stays literal). */
const HEADING_RE = /^(#{1,6})\s+(\S.*|.)$/;
/** Setext underline (3+ so a stray `=`/`-` stays literal): `=` is level 1, `-` level 2. */
const SETEXT_RE = /^ {0,3}(={3,}|-{3,})[ \t]*$/;
/** Deepest heading level chat recognizes (`# `, `## `, `### `, as in Discord). */
const CHAT_HEADING_MAX_LEVEL = 3;
/** Discord's subtext line: `-# text` (space required). */
const SUBTEXT_RE = /^-#\s+(\S.*|.)$/;
/** Thematic break: 3+ of one of `-`, `*`, `_`, optionally spaced (CommonMark). */
const RULE_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** Unordered list item: `- text` (space required so `*italic*` stays literal). */
const UNORDERED_ITEM_RE = /^([ \t]*)[-*+]\s+(\S.*|.)$/;
/** Ordered list item: `1. text` / `1) text`. */
const ORDERED_ITEM_RE = /^([ \t]*)(\d{1,9})[.)]\s+(\S.*|.)$/;
/** A list starts at most 3 spaces in; deeper, it is text. */
const LIST_ROOT_MAX_INDENT = 3;
/** Indented 2+ columns past its parent, an item nests under the item above it. */
const LIST_NEST_INDENT = 2;
const LIST_MAX_DEPTH = 5;

/** A heading's text without its optional closing sequence: `## Title ##`. */
function withoutHeadingClose(text: string): string {
  const said = text.trimEnd();
  let end = said.length;
  while (said[end - 1] === "#") end--;
  return end < said.length && /\s/.test(said[end - 1] ?? "") ? said.slice(0, end) : text;
}

function indentWidth(lead: string): number {
  let width = 0;
  for (const c of lead) width += c === "\t" ? 4 : 1;
  return width;
}

/** A delimiter-row cell: `---`, `:--`, `--:` or `:-:`. */
const TABLE_DELIM_CELL_RE = /^:?-+:?$/;
/** A delimiter row's characters; a cheap test before splitting it. */
const TABLE_DELIM_ROW_RE = /^[ \t:|-]+$/;
const TABLE_MAX_COLUMNS = 32;
/** Cells, headers included, across every table in one message. */
const TABLE_MAX_CELLS = 2000;

/**
 * A row's cells, split on pipes outside inline code; `\|` is a literal pipe.
 * Undefined for a line with no splitting pipe. Outer pipes are optional.
 */
function splitTableRow(line: string): string[] | undefined {
  const cells: string[] = [];
  let cell = "";
  let pipes = 0;
  /** Length of the backtick run that opened the current code span, or 0. */
  let code = 0;
  const lastRun = lastBacktickRuns(line);
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && line[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (c === "`") {
      let run = 1;
      while (line[i + run] === "`") run++;
      if (code === run) code = 0;
      else if (code === 0 && (lastRun.get(run) ?? -1) > i) code = run;
      cell += line.slice(i, i + run);
      i += run - 1;
    } else if (c === "|" && code === 0) {
      pipes++;
      cells.push(cell);
      cell = "";
    } else {
      cell += c;
    }
  }
  cells.push(cell);
  if (pipes === 0) return undefined;
  if (line.trimStart().startsWith("|")) cells.shift();
  if (cells.length > 1 && cells[cells.length - 1].trim() === "" && line.trimEnd().endsWith("|")) cells.pop();
  return cells.map((s) => s.trim());
}

/**
 * Start of the last backtick run of each length, so whether a run has a closer
 * is one lookup rather than a scan per opener (quadratic on hostile input).
 */
function lastBacktickRuns(line: string): Map<number, number> {
  const last = new Map<number, number>();
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== "`") continue;
    let n = 1;
    while (line[i + n] === "`") n++;
    last.set(n, i);
    i += n - 1;
  }
  return last;
}

/** A table's empty shell when `line` is a header row and `next` its delimiter row (GFM). */
function tableHead(line: string, next: string): MdTable | undefined {
  if (!line.includes("|") || !TABLE_DELIM_ROW_RE.test(next) || !next.includes("|")) return undefined;
  const delims = splitTableRow(next);
  if (!delims || !delims.every((d) => TABLE_DELIM_CELL_RE.test(d))) return undefined;
  const header = splitTableRow(line);
  if (!header || header.length !== delims.length || header.length > TABLE_MAX_COLUMNS) return undefined;
  const align = delims.map((d): MdAlign => {
    const left = d.startsWith(":");
    const right = d.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : undefined;
  });
  return { type: "table", align, header, rows: [] };
}

/**
 * Split into headings, list runs, tables and remaining text. Boundary newlines fold
 * into the extracted block's margin; chunks without blocks pass through unchanged.
 */
function splitHeadingListBlocks(src: string, document: boolean, budget: TableBudget): MdBlock[] {
  const blocks: MdBlock[] = [];
  const maxHeading = document ? 6 : CHAT_HEADING_MAX_LEVEL;
  let textLines: string[] = [];
  /** The open list and the lists nested in it, outermost first, with their indents. */
  let lists: { indent: number; list: MdList }[] = [];

  const flushText = () => {
    if (textLines.length > 0) {
      const text = textLines.join("\n").replace(/^\n/, "").replace(/\n$/, "");
      if (text !== "") blocks.push({ type: "text", text });
      textLines = [];
    }
  };
  const flushList = () => {
    if (lists.length > 0) {
      blocks.push(lists[0].list);
      lists = [];
    }
  };
  const newList = (ordered: boolean, start: number): MdList => ({ type: "list", ordered, start, items: [] });

  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Before the rule check: `---` under a paragraph underlines it (CommonMark).
    const setext = SETEXT_RE.exec(line);
    if (setext) {
      let start = textLines.length;
      while (start > 0 && textLines[start - 1].trim() !== "") start--;
      if (start < textLines.length) {
        const text = textLines.splice(start).map((l) => l.trim()).join("\n");
        flushText();
        blocks.push({ type: "heading", level: setext[1][0] === "=" ? 1 : 2, text });
        continue;
      }
    }
    // Before lists, so `- - -` / `* * *` are a rule rather than an item.
    if (RULE_RE.test(line)) {
      flushText();
      flushList();
      blocks.push({ type: "rule" });
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading && heading[1].length <= maxHeading) {
      flushText();
      flushList();
      blocks.push({ type: "heading", level: heading[1].length, text: withoutHeadingClose(heading[2]).trim() });
      continue;
    }
    const subtext = SUBTEXT_RE.exec(line);
    if (subtext) {
      flushText();
      flushList();
      blocks.push({ type: "subtext", text: subtext[1].trim() });
      continue;
    }
    const ordered = ORDERED_ITEM_RE.exec(line);
    const unordered = ordered ? null : UNORDERED_ITEM_RE.exec(line);
    const indent = indentWidth((ordered ?? unordered)?.[1] ?? "");
    if ((ordered || unordered) && (lists.length > 0 || indent <= LIST_ROOT_MAX_INDENT)) {
      flushText();
      const isOrdered = Boolean(ordered);
      const start = ordered ? parseInt(ordered[2], 10) : 1;
      const text = (ordered?.[3] ?? unordered![2]).trim();
      while (lists.length > 1 && indent < lists[lists.length - 1].indent) lists.pop();
      const top = lists[lists.length - 1];
      if (top && indent >= top.indent + LIST_NEST_INDENT && lists.length < LIST_MAX_DEPTH) {
        const parent = top.list.items.length - 1;
        const children = (top.list.children ??= []);
        const child = (children[parent] ??= newList(isOrdered, start));
        child.items.push(text);
        lists.push({ indent, list: child });
        continue;
      }
      if (lists.length === 1 && top.list.ordered !== isOrdered) flushList();
      if (lists.length === 0) lists = [{ indent, list: newList(isOrdered, start) }];
      lists[lists.length - 1].list.items.push(text);
      continue;
    }
    flushList();
    const table = i + 1 < lines.length ? tableHead(line, lines[i + 1]) : undefined;
    if (table && budget.cells >= table.header.length) {
      flushText();
      const width = table.header.length;
      budget.cells -= width;
      let j = i + 2;
      // Rows past the budget stay text, and a `||` alone closes a spoiler around the table.
      for (; j < lines.length && !["", "||"].includes(lines[j].trim()) && budget.cells >= width; j++) {
        const cells = splitTableRow(lines[j]);
        if (!cells) break;
        table.rows.push(table.header.map((_, c) => cells[c] ?? ""));
        budget.cells -= width;
      }
      blocks.push(table);
      i = j - 1;
      continue;
    }
    textLines.push(line);
  }
  flushText();
  flushList();
  if (!document && blocks.every((b) => b.type === "text")) {
    return [{ type: "text", text: src }];
  }
  return blocks;
}

export type MdLinkSegment =
  | { type: "text"; value: string }
  | { type: "link"; text: string; url: string }
  /** A link whose label names another host: shown as its literal source, never masked. */
  | { type: "spoof"; text: string; url: string };

/**
 * What follows the text of `[text](url)`, http(s) only so pseudo-scheme URLs stay
 * literal. The destination may be `<url>` or hold balanced parens (`/wiki/Foo_(bar)`),
 * as in CommonMark.
 */
const LINK_ADDRESS_RE = /\]\((?:<(https?:\/\/[^\s<>]+)>|(https?:\/\/(?:[^\s()]|\([^\s()]*\))+))\)/y;
/** Where a link's text ends, if it is one: it has neither. */
const LABEL_END_RE = /[\]\n]|$/g;

/** What a domain is spelled with, in any script and with fullwidth/ideographic dots. */
const DOMAIN_CHARS_RE = /[\p{L}\p{N}.．。｡-]+/gu;
/** The domain-like token at the start of a run of those: sought only there, not from every letter. */
const LEADING_DOMAIN_RE = /^(?:[\p{L}\p{N}-]+[.．。｡])+\p{L}{2,}/u;

/** Whether a scheme-less host reads as a domain: its suffix is a real ICANN one, so `package.json` is a file name. */
export function isIcannHost(host: string): boolean {
  return parseDomain(host).isIcann === true;
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/**
 * Whether a link label names a host other than the link's own, so masking it
 * would show one destination and open another.
 */
export function linkLabelSpoofs(label: string, url: string): boolean {
  const real = hostOf(url);
  if (!real) return true;
  // What isn't seen in a name doesn't make it another.
  const text = label.replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  let last = 0;
  for (const run of text.matchAll(DOMAIN_CHARS_RE)) {
    let at = run.index;
    for (const part of run[0].split(/(?<=[.．。｡])(?=[.．。｡])/)) {
      const from = at + (/^[.．。｡]/.test(part) ? 1 : 0);
      at += part.length;
      const named = LEADING_DOMAIN_RE.exec(text.slice(from, at))?.[0];
      if (!named) continue;
      const schemed = /https?:\/\/$/i.test(text.slice(Math.max(last, from - 8), from));
      last = from + named.length;
      const host = hostOf(`http://${named}`);
      if (host === real || (host && !schemed && !isIcannHost(host))) continue;
      return true;
    }
  }
  return false;
}

/**
 * Split on markdown links. `![alt](url)` yields the bare URL so it embeds like a
 * pasted image. A link whose label names another host is a `spoof`, rendered as
 * its source so every URL in it is linked to where it says. An opening bracket after
 * an odd run of backslashes is escaped.
 */
export function splitMarkdownLinks(src: string): MdLinkSegment[] {
  const out: MdLinkSegment[] = [];
  let last = 0;
  // Where a label opened here would end, and the address after it. They hold for every
  // bracket up to there, or a run of `[` would each read to the end.
  let close = 0;
  let address: RegExpExecArray | null = null;
  let image = -1;
  for (let at = src.includes("](") ? 0 : src.length; at < src.length; at++) {
    const c = src[at];
    if (c === "\\") at++;
    else if (c === "!") image = at + 1;
    if (c !== "[") continue;
    if (close <= at) {
      LABEL_END_RE.lastIndex = at;
      close = LABEL_END_RE.exec(src)!.index;
      LINK_ADDRESS_RE.lastIndex = close;
      address = LINK_ADDRESS_RE.exec(src);
    }
    if (!address || close === at + 1) continue;
    const start = image === at ? at - 1 : at;
    const text = src.slice(at + 1, close);
    const url = address[1] ?? address[2];
    if (start > last) out.push({ type: "text", value: src.slice(last, start) });
    if (image === at) out.push({ type: "text", value: url });
    else out.push({ type: linkLabelSpoofs(text, url) ? "spoof" : "link", text, url });
    last = close + address[0].length;
    at = last - 1;
  }
  if (last < src.length) out.push({ type: "text", value: src.slice(last) });
  return out;
}

/** Inline code; an opening backtick after an odd run of backslashes is escaped. */
const INLINE_CODE_RE = /`(?<=(?:^|[^\\])(?:\\\\)*`)([^`\n]+)`/g;

/** Split out `` `inline code` `` so the URL/nostr tokenizer can skip it. */
export function splitInlineCode(src: string): InlineCodeSegment[] {
  const out: InlineCodeSegment[] = [];
  let last = 0;
  INLINE_CODE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_CODE_RE.exec(src)) !== null) {
    if (m.index > last) out.push({ code: false, value: src.slice(last, m.index) });
    out.push({ code: true, value: m[1] });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ code: false, value: src.slice(last) });
  return out;
}

const blankOut = (s: string) => s.replace(/[^\n]/g, " ");

/**
 * `src` with what renders as code (fences, inline code) blanked to spaces,
 * offsets kept — for scans deriving tags or embeds, which must not see a URL
 * or reference the reader is shown as literal code.
 */
export function withoutCode(src: string): string {
  const outside = (s: string) => s.replace(INLINE_CODE_RE, blankOut);
  let out = "";
  let last = 0;
  for (const m of matchFences(src)) {
    // An empty fence renders as text (see `splitFencedBlocks`).
    if (m[2].trim() === "") continue;
    out += outside(src.slice(last, m.index)) + blankOut(m[0]);
    last = m.index + m[0].length;
  }
  return out + outside(src.slice(last));
}

/** Inline styles and their marks, in tie-break priority order (longer marks first). */
const STYLES: ReadonlyArray<{ type: InlineFormat; mark: string }> = [
  { type: "strong", mark: "**" },
  { type: "u", mark: "__" },
  { type: "s", mark: "~~" },
  { type: "spoiler", mark: "||" },
  { type: "em", mark: "*" },
  { type: "em", mark: "_" },
];
/** Styles nested deeper than this stay literal, or `||||||…` would overflow the stack. */
const MAX_STYLE_DEPTH = 32;

/** Where a style is, marks and all. One around nothing but spaces is `blank`, and stays literal. */
interface Styled {
  start: number;
  end: number;
  blank: boolean;
}

function styledAt(text: string, mark: string, start: number, end: number): Styled {
  return { start, end, blank: text.slice(start + mark.length, end - mark.length).trim() === "" };
}

/**
 * What is between two pairs of `mark` from `from` on, the second not one of three, so
 * `**bold *and italic***` closes at the LAST `**`.
 */
function findPaired(text: string, mark: string, from: number): Styled | undefined {
  const start = text.indexOf(mark, from);
  let close = start < 0 ? -1 : text.indexOf(mark, start + 3);
  if (close < 0) return undefined;
  while (text[close + 2] === mark[0]) close++;
  return styledAt(text, mark, start, close + 2);
}

/**
 * What is between the single `mark` at `start` and the next, both at a word's edge, so
 * `2*3*4` and snake_case stay literal. Whatever is before `from` doesn't count.
 */
function singleAt(text: string, mark: string, start: number, from: number): Styled | undefined {
  const close = text.indexOf(mark, start + 1);
  if (close < start + 2) return undefined;
  const inner = text.slice(start + 1, close);
  if (inner.includes("\n") || (mark === "*" && inner !== inner.trim())) return undefined;
  const after = text[close + 1] ?? "";
  if ((start > from && /\w/.test(text[start - 1])) || /\w/.test(after) || after === mark) return undefined;
  return styledAt(text, mark, start, close + 1);
}

function findSingle(text: string, mark: string, from: number): Styled | undefined {
  for (let at = text.indexOf(mark, from); at >= 0; at = text.indexOf(mark, at + 1)) {
    const found = singleAt(text, mark, at, from);
    if (found) return found;
  }
  return undefined;
}

/**
 * Stands in for one atom (an opaque token, or an escaped character) while
 * delimiters are matched: neither a word character nor whitespace.
 */
const ATOM = "\uE000";
/** The shrug as `/shrug` sends it. */
const SHRUG = "\u00af\\_(\u30c4)_/\u00af";
/**
 * `\*` etc.: the markdown punctuation a backslash makes literal. A shrug, also
 * Discord's `¯\\_(ツ)_/¯`, is a face rather than an escape and emphasis, as in
 * Vector's `shrugExtension`.
 */
const ESCAPE_RE = /(\u00af\\{1,2}_\(\u30c4\)_\/\u00af)|\\([\\`*_~|#>\-+=.!()[\]])|\uE000/g;

export type InlineAtom<A> = { atom: A };

/**
 * Parse inline formatting across a run of text and opaque atoms (links,
 * mentions), so `**see https://…**` spans the link. Backslash escapes are
 * resolved into literal text.
 */
export function parseInlineRun<A>(parts: ReadonlyArray<string | InlineAtom<A>>): InlineNode<A>[] {
  // Slots are consumed in document order; a literal ATOM in the input is itself a slot.
  const slots: Array<{ text: string } | InlineAtom<A>> = [];
  let src = "";
  for (const part of parts) {
    if (typeof part !== "string") {
      slots.push(part);
      src += ATOM;
      continue;
    }
    src += part.replace(ESCAPE_RE, (m: string, shrug: string | undefined, ch: string | undefined) => {
      slots.push({ text: shrug ? SHRUG : ch ?? m });
      return ATOM;
    });
  }
  if (slots.length === 0) return parseEncoded(src) as InlineNode<A>[];
  return resolveAtoms(parseEncoded(src), slots, { next: 0 });
}

/** Part of a run cut by `cutSpoilers`: one outside any spoiler, what one hides, or a `||` of none. */
export type SpoilerCut<A> = string | InlineAtom<A> | { hidden: Array<string | InlineAtom<A>> } | { bars: true };

/**
 * A run cut at every `||` that is a mark, where `parseInlineRun` finds one. What is
 * between two cuts is as it was written, escapes and all.
 */
export function cutSpoilers<A>(parts: ReadonlyArray<string | InlineAtom<A>>): SpoilerCut<A>[] {
  // The run as it is parsed, and what each stretch of that was.
  let src = "";
  const written: Array<{ part: string | InlineAtom<A>; length: number }> = [];
  const add = (part: string | InlineAtom<A>, read: string) => {
    if (read) written.push({ part, length: read.length });
    src += read;
  };
  for (const part of parts) {
    if (typeof part !== "string") {
      add(part, ATOM);
      continue;
    }
    let last = 0;
    const text = (to?: number) => add(part.slice(last, to), part.slice(last, to));
    for (const escape of part.matchAll(ESCAPE_RE)) {
      text(escape.index);
      add(escape[0], ATOM);
      last = escape.index + escape[0].length;
    }
    text();
  }

  const out: SpoilerCut<A>[] = [];
  let next = 0;
  let within = 0;
  /** Moves the next `length` of `src` into `to`, or past it. */
  const take = (length: number, to?: SpoilerCut<A>[]) => {
    while (length > 0) {
      const { part, length: whole } = written[next];
      const n = Math.min(length, whole - within);
      const taken = typeof part === "string" && n < whole ? part.slice(within, within + n) : part;
      const before = to?.[to.length - 1];
      if (typeof taken === "string" && typeof before === "string") to![to!.length - 1] = before + taken;
      else to?.push(taken);
      length -= n;
      within += n;
      if (within < whole) continue;
      next++;
      within = 0;
    }
  };
  const lengthOf = (nodes: InlineNode[]): number =>
    nodes.reduce((sum, node) => sum + (node.type === "text" ? node.value.length : lengthOf(node.children) + (node.type === "em" ? 2 : 4)), 0);
  const cut = (nodes: InlineNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") {
        let from = 0;
        for (let at = node.value.indexOf("||"); at >= 0; at = node.value.indexOf("||", from)) {
          take(at - from, out);
          take(2);
          out.push({ bars: true });
          from = at + 2;
        }
        take(node.value.length - from, out);
      } else if (node.type === "spoiler") {
        const hidden: Array<string | InlineAtom<A>> = [];
        take(2);
        take(lengthOf(node.children), hidden);
        take(2);
        out.push({ hidden });
      } else {
        const mark = node.type === "em" ? 1 : 2;
        take(mark, out);
        cut(node.children);
        take(mark, out);
      }
    }
  };
  cut(parseEncoded(src));
  return out;
}

/**
 * Whether `part` of a message is anywhere between its first `||` and its last, so that one of
 * its spoilers may hide it, for what shows it apart from the rest. Tells of more than is
 * hidden, never of less.
 */
export function maybeInSpoiler(content: string, part: string): boolean {
  const first = content.indexOf("||");
  return first >= 0 && content.slice(first, content.lastIndexOf("||")).includes(part);
}

/** Parse inline formatting into an AST; degenerate delimiters stay literal. */
export function parseInline(text: string): InlineNode[] {
  return parseInlineRun<never>([text]);
}

function resolveAtoms<A>(
  nodes: InlineNode[],
  slots: ReadonlyArray<{ text: string } | InlineAtom<A>>,
  cursor: { next: number },
): InlineNode<A>[] {
  const out: InlineNode<A>[] = [];
  const pushText = (value: string) => {
    if (value === "") return;
    const prev = out[out.length - 1];
    if (prev?.type === "text") prev.value += value;
    else out.push({ type: "text", value });
  };
  for (const node of nodes) {
    if (node.type !== "text") {
      out.push({ type: node.type, children: resolveAtoms(node.children, slots, cursor) });
      continue;
    }
    const pieces = node.value.split(ATOM);
    pieces.forEach((piece, i) => {
      if (i > 0) {
        const slot = slots[cursor.next++];
        if ("text" in slot) pushText(slot.text);
        else out.push({ type: "atom", atom: slot.atom } as InlineNode<A>);
      }
      pushText(piece);
    });
  }
  return out;
}

function parseEncoded(text: string, depth = 0): InlineNode[] {
  const out: InlineNode[] = [];
  const find = (mark: string, from: number) => (mark.length === 2 ? findPaired : findSingle)(text, mark, from);
  let from = 0;
  // The next of each style, looked for again only once it is behind: a search for all of
  // them after every one found would take the square of the text's length.
  const next = depth < MAX_STYLE_DEPTH ? STYLES.map(({ mark }) => find(mark, 0)) : [];
  for (;;) {
    let best = -1;
    next.forEach((found, i) => {
      const { mark } = STYLES[i];
      if (found && found.start < from) found = next[i] = find(mark, from);
      // What stood before a mark right here no longer counts.
      else if (mark.length === 1 && text[from] === mark) found = next[i] = singleAt(text, mark, from, from) ?? found;
      if (found && !found.blank && (best < 0 || found.start < next[best]!.start)) best = i;
    });
    if (best < 0) break;
    const { type, mark } = STYLES[best];
    const { start, end } = next[best]!;
    if (start > from) out.push({ type: "text", value: text.slice(from, start) });
    out.push({ type, children: parseEncoded(text.slice(start + mark.length, end - mark.length), depth + 1) });
    from = end;
  }
  if (from < text.length) out.push({ type: "text", value: text.slice(from) });
  return out;
}
