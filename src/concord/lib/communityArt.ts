/**
 * A stable hue (0-359) from the community id, for fallback artwork. djb2, as in
 * `meshIdentity.ts`.
 */
export function communityHue(id: string): number {
  let hash = 5381;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 33) + id.charCodeAt(i)) >>> 0;
  return hash % 360;
}

/** The generated wash behind a community's monogram tile / banner strip. */
export function communityWash(hue: number, strength = 1): string {
  return (
    `linear-gradient(135deg, hsl(${hue} 70% 52% / ${0.42 * strength}) 0%,`
    + ` hsl(${(hue + 48) % 360} 72% 46% / ${0.16 * strength}) 55%,`
    + ` hsl(${(hue + 96) % 360} 70% 40% / ${0.06 * strength}) 100%)`
  );
}
