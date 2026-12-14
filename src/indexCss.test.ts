import { readFileSync } from "node:fs";

import postcss from "postcss";
import selectorParser from "postcss-selector-parser";
import { describe, expect, it } from "vitest";

// Modal layers write to <body> on every open and close (Radix's inline
// `pointer-events: none`, react-remove-scroll-bar's `data-scroll-locked` and its
// variable). Whatever reaches every element from there restyles the whole
// document twice per dialog: ~0.3 s apiece on a phone. See AGENTS.md,
// "Performance rules that have regressed before".

const css = postcss.parse(readFileSync("src/index.css", "utf8"));

/** Selectors that test an attribute of <body> and then descend from it. */
function descendFromBodyAttribute(selector: string): boolean {
  let found = false;
  selectorParser((root) => {
    root.each((sel) => {
      let bodyWithAttribute = false;
      let compoundIsBody = false;
      let compoundHasAttribute = false;
      sel.walk((node) => {
        if (node.type === "combinator") {
          if (compoundIsBody && compoundHasAttribute) bodyWithAttribute = true;
          if (bodyWithAttribute) found = true;
          compoundIsBody = compoundHasAttribute = false;
        } else if (node.type === "tag" && node.value === "body") compoundIsBody = true;
        else if (node.type === "attribute") compoundHasAttribute = true;
      });
    });
  }).processSync(selector);
  return found;
}

describe("index.css", () => {
  it("never matches a descendant through an attribute of <body>", () => {
    const offending: string[] = [];
    css.walkRules((rule) => {
      if (descendFromBodyAttribute(rule.selector)) offending.push(rule.selector);
    });
    expect(offending, "set a custom property on body and read it below instead").toEqual([]);
  });

  it("registers the scroll lock's body variable as non-inherited", () => {
    let registered: Record<string, string> | undefined;
    css.walkAtRules("property", (at) => {
      if (at.params.trim() !== "--removed-body-scroll-bar-size") return;
      registered = {};
      at.walkDecls((d) => void (registered![d.prop] = d.value));
    });
    expect(registered?.inherits).toBe("false");
  });

  it("strips only backdrop-filter under Remove blur: spoilers hide their media with `filter`", () => {
    const stripped: string[] = [];
    css.walkRules((rule) => {
      if (rule.selector.includes("data-reduce-blur")) rule.walkDecls((d) => void stripped.push(d.prop));
    });
    expect(stripped).not.toEqual([]);
    expect(stripped.filter((prop) => !prop.endsWith("backdrop-filter"))).toEqual([]);
  });

  it("claims the system emoji font for emoji-presentation code points only", () => {
    let range: string | undefined;
    css.walkAtRules("font-face", (at) => {
      let family: string | undefined;
      at.walkDecls("font-family", (d) => void (family = d.value));
      if (family === '"Armada Emoji"') at.walkDecls("unicode-range", (d) => void (range = d.value));
    });
    const spans = (range ?? "").split(",").map((part) => {
      const [lo, hi = lo] = part.trim().replace(/^U\+/i, "").split("-");
      return [parseInt(lo, 16), parseInt(hi, 16)];
    });
    const claimed = (cp: number) => spans.some(([lo, hi]) => cp >= lo && cp <= hi);
    const missed: string[] = [];
    const stolen: string[] = [];
    for (let cp = 0x20; cp < 0x1fb00; cp++) {
      const ch = String.fromCodePoint(cp);
      const flag = cp >= 0x1f1e6 && cp <= 0x1f1ff;
      const emoji = /\p{Emoji_Presentation}/u.test(ch) && !flag;
      if (emoji && !claimed(cp)) missed.push(cp.toString(16));
      // Below the pictograph blocks, text-default symbols (↔ ▶ ❤ #) stay with the text font.
      if (!emoji && claimed(cp) && (cp < 0x1f300 || flag) && cp !== 0x200d && cp !== 0xfe0f) stolen.push(cp.toString(16));
    }
    expect(missed).toEqual([]);
    expect(stolen).toEqual([]);
  });

  it("recognizes the shapes the first rule exists to catch", () => {
    expect(descendFromBodyAttribute(':where(body:not([style*="pointer-events: none"])) .timeline-row > *')).toBe(true);
    expect(descendFromBodyAttribute("body[data-scroll-locked] .row")).toBe(true);
    expect(descendFromBodyAttribute('body[style*="pointer-events: none"]')).toBe(false);
    expect(descendFromBodyAttribute(".timeline-row > *")).toBe(false);
    expect(descendFromBodyAttribute("html[data-reduce-motion] *")).toBe(false);
  });
});
