/** Past these an image fitted whole is a sliver: inline previews crop it. */
export const INLINE_MAX_TALL = 2; // height / width
export const INLINE_MAX_WIDE = 3; // width / height

/** The lightbox switches to fit-the-short-side-and-pan past these. */
export const LIGHTBOX_MAX_TALL = 3;
export const LIGHTBOX_MAX_WIDE = 3;

export type LongShape = "tall" | "wide";

export function longShape(
  w: number,
  h: number,
  maxTall: number,
  maxWide: number,
): LongShape | null {
  if (!(w > 0) || !(h > 0)) return null;
  if (h / w > maxTall) return "tall";
  if (w / h > maxWide) return "wide";
  return null;
}
