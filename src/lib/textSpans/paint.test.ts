import { describe, expect, it } from "vitest";

import { builtinThemes, themePresets } from "@/themes";

import { contrast, edgeOf, hexRgb, inkOf, markTextSpans, MIN_CONTRAST, palette, readableColor, SENTINELS } from "./paint";
import { COLOR_NAMES, extractTextSpans, type TextSpan } from "./spans";

/** Marked text with `{`/`}` for colour edges and `[`/`]` for a time's. */
function shown(markup: string): string {
  const { plain, spans } = extractTextSpans(markup);
  return shownSpans(plain, spans);
}

function shownSpans(text: string, spans: TextSpan[]): string {
  const marked = markTextSpans(text, spans);
  if (!marked) return text;
  return marked.text.replace(SENTINELS, (s) => ({ open: "{", shut: "}", timeOpen: "[", timeShut: "]" })[edgeOf(s.codePointAt(0)!)!.type]);
}

describe("span edges", () => {
  it("sit on the text they colour", () => {
    expect(shown("say <rainbow>hello</rainbow> world")).toBe("say {hello} world");
    expect(shown("<rainbow>  padded  </rainbow>!")).toBe("  {padded}  !");
    expect(shown("**<rainbow>bold</rainbow>** and *<color red>it</color>*")).toBe("**{bold}** and *{it}*");
  });

  it("keep off block prefixes and whole-line syntax", () => {
    expect(shown("<rainbow># Title here</rainbow>")).toBe("# {Title here}");
    expect(shown("<rainbow>> quoted\n- item</rainbow>")).toBe("> {quoted\n- item}");
    expect(shown("<rainbow>a\n\n---\n\nb</rainbow>")).toBe("{a\n\n---\n\nb}");
    expect(shown("<rainbow>a\n| x | y |</rainbow>")).toBe("{a}\n| x | y |");
  });

  it("step off links, references, shortcodes and hashtags rather than touch them", () => {
    expect(shown("see <rainbow>https://a.io/x now</rainbow>")).toBe("see https://a.io/x {now}");
    expect(shown("<rainbow>go #nostr</rainbow> ok")).toBe("{go} #nostr ok");
    expect(shown("<rainbow>hi :wave:</rainbow>")).toBe("{hi} :wave:");
    expect(shown("x <rainbow>https://a.io/y</rainbow> y")).toBe("x https://a.io/y y");
  });

  it("never land in code, after an escape, or inside a delimiter run", () => {
    expect(shown("<rainbow>a `b` c</rainbow>")).toBe("{a `b` c}");
    // A span another client started inside code starts after it.
    expect(shownSpans("`a b` c", [{ kind: "color", from: 3, to: 7, effect: "rainbow", colors: [] }])).toBe("`a b` {c}");
    expect(shown("\\<rainbow>*x</rainbow>")).toBe("\\*{x}");
  });

  it("frame a time exactly", () => {
    expect(shown("at <t:1618953600:t> <rainbow>sharp</rainbow>")).toBe("at [2021-04-20 21:20 UTC] {sharp}");
  });

  it("leave text holding a mark already unmarked", () => {
    expect(markTextSpans("a\u{F0000}b", [{ kind: "color", from: 0, to: 1, effect: "rainbow", colors: [] }])).toBeUndefined();
  });
});

const themes = [
  ...Object.entries(builtinThemes).map(([name, colors]) => [`built-in ${name}`, colors] as const),
  ...Object.entries(themePresets).map(([name, preset]) => [`preset ${name}`, preset.colors] as const),
];

const rgbOf = (css: string) => css.match(/\d+/g)!.map(Number) as [number, number, number];

describe("the readability floor holds on every real theme", () => {
  for (const [name, colors] of themes) {
    it(name, () => {
      const ink = inkOf(colors);
      const reads = (css: string) => contrast(rgbOf(css), ink.background) >= MIN_CONTRAST - 0.05;
      for (const hex of COLOR_NAMES.values()) expect(reads(readableColor(hexRgb(hex), ink)), hex).toBe(true);
      const sweep = palette({ effect: "rainbow", colors: [] }, 200, ink);
      for (let i = 0; i < 200; i++) expect(reads(sweep(i))).toBe(true);
      const grey = palette({ effect: "gradient", colors: ["#000000", "#ffffff", "#ffff00"] }, 30, ink);
      for (let i = 0; i < 30; i++) expect(reads(grey(i))).toBe(true);
    });
  }

  it("changes nothing that already reads", () => {
    expect(readableColor([255, 255, 255], inkOf(builtinThemes.dark))).toBe("rgb(255, 255, 255)");
    expect(readableColor([0, 0, 0], inkOf(builtinThemes.light))).toBe("rgb(0, 0, 0)");
  });

  it("darkens on a light theme and lightens on a dark one", () => {
    const sum = (css: string) => rgbOf(css).reduce((a, b) => a + b, 0);
    expect(sum(readableColor(hexRgb("#ffff00"), inkOf(builtinThemes.light)))).toBeLessThan(255 * 2);
    expect(sum(readableColor(hexRgb("#000080"), inkOf(builtinThemes.dark)))).toBeGreaterThan(128);
  });
});

describe("palettes", () => {
  it("paint a long run in a bounded number of shades", () => {
    const at = palette({ effect: "rainbow", colors: [] }, 1000, inkOf(builtinThemes.dark));
    expect(new Set(Array.from({ length: 1000 }, (_, i) => at(i))).size).toBeLessThanOrEqual(96);
  });

  it("run a gradient from its first stop to its last", () => {
    const ink = inkOf(builtinThemes.dark);
    const at = palette({ effect: "gradient", colors: ["#ff8080", "#80ff80"] }, 5, ink);
    expect(at(0)).toBe(readableColor([255, 128, 128], ink));
    expect(at(4)).toBe(readableColor([128, 255, 128], ink));
  });
});
