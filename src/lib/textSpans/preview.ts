import { palette, type TextInk } from "./paint";
import { colorCommand, colorMarkupPairs, type ColorEffect } from "./spans";

/**
 * What the composer previews of colour markup: the markup
 * recedes, and the text between it takes the colours a send will carry. Offsets are
 * string indices of the composer's text.
 */
export interface ComposerColorPaint {
  /** Markup to draw as receding markers. */
  marks: Array<[number, number]>;
  /** Coloured ranges; `colorsFor(n)` gives the colour of the `i`th of its `n` painted glyphs. */
  spans: Array<{ from: number; to: number; colorsFor: (n: number) => (i: number) => string }>;
}

export function composerColorPaint(src: string, ink: TextInk): ComposerColorPaint | undefined {
  const marks: Array<[number, number]> = [];
  const spans: ComposerColorPaint["spans"] = [];
  const span = (from: number, to: number, effect: ColorEffect, colors: string[]) =>
    spans.push({ from, to, colorsFor: (n) => palette({ effect, colors }, n, ink) });
  // A leading `/rainbow text` previews as the markup it sends.
  const command = colorCommand(src);
  if (command && !("error" in command)) {
    marks.push([0, command.prefixEnd]);
    span(command.prefixEnd, src.length, command.effect, command.colors);
  }
  for (const p of colorMarkupPairs(src)) {
    marks.push(p.open, p.close);
    span(p.open[1], p.close[0], p.effect, p.colors);
  }
  return marks.length ? { marks, spans } : undefined;
}
