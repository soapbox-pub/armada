import { describe, expect, it } from "vitest";

import { markTextSpans } from "./paint";
import { extractTextSpans } from "./spans";

// A sender controls the whole text and up to 64 spans; marking runs on every reader's
// main thread, so no input may make it superlinear (a `[`-only line once took 2.3 s).
describe("hostile text marks and extracts in linear time", () => {
  const n = 60_000;
  const cases: Record<string, string> = {
    brackets: "[".repeat(n),
    parens: "[a](" + "(".repeat(n),
    colons: ":a".repeat(n / 2),
    angles: "<a".repeat(n / 2),
    tags: "<rainbow>".repeat(n / 9),
    fonts: "<font color=".repeat(n / 12),
    backticks: "`a".repeat(n / 2),
    prefixes: "> - # x\n".repeat(n / 8),
    hashtags: "#a ".repeat(n / 3),
    stars: "*".repeat(n),
  };
  for (const [name, text] of Object.entries(cases)) {
    it(name, () => {
      const length = [...text].length;
      const spans = Array.from({ length: 64 }, (_, i) => ({ kind: "color" as const, from: i, to: length - i, effect: "rainbow" as const, colors: [] }));
      const start = performance.now();
      markTextSpans(text, spans);
      extractTextSpans(text);
      expect(performance.now() - start).toBeLessThan(500);
    });
  }
});
