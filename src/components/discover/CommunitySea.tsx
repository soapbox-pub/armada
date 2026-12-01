import { memo, useEffect, useRef, useState } from "react";

import { communityHue } from "@/concord/lib/communityArt";
import { BoundedMap } from "@/lib/boundedMap";
import { cn } from "@/lib/utils";

/**
 * A community's own ASCII sea, for a listing with no banner: the landing page's
 * {@link AsciiSea} surface, frozen and drawn once into a canvas (a text grid would
 * be hundreds of spans per card). Every cell is coloured by its height, deep water
 * to foam, on a palette led by the icon's own colour and a wave shape taken from
 * the community id, so no two seas match.
 */

const COLS = 90;
const ROWS = 18;
/** Trough to foam: the glyphs each depth band draws with. */
const BANDS = [" .", ".,", ",-", "-~", "≈"] as const;
const FOAM = 0.8;

/** djb2, as {@link communityHue}: a stable number per community. */
function seedOf(id: string): number {
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 33) + id.charCodeAt(i)) >>> 0;
  return h;
}

/** Per community, the palette (five stops) and the background, from a base hue. */
function paletteOf(seed: number, deep: number): { stops: string[]; ground: string } {
  const pick = (shift: number, mod: number) => ((seed >>> shift) ^ Math.imul(seed, 2654435761) >>> (shift + 3)) % mod;
  // Mid-water drifts from the base by a per-community amount and direction; foam contrasts.
  const turn = (pick(3, 2) ? 1 : -1) * (25 + pick(5, 70));
  const mid = (deep + turn + 360) % 360;
  const foam = (deep + turn * 2 + 140 + pick(9, 60) + 360) % 360;
  return {
    stops: [
      `hsl(${deep} 60% 34%)`,
      `hsl(${deep} 70% 46%)`,
      `hsl(${mid} 75% 55%)`,
      `hsl(${mid} 80% 66%)`,
      `hsl(${foam} 95% 78%)`,
    ],
    ground: `hsl(${deep} 50% 9%)`,
  };
}

function paint(canvas: HTMLCanvasElement, seed: number, deep: number): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const font = "bold 13px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.font = font;
  const cw = ctx.measureText("0").width || 8;
  const ch = 14;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.ceil(COLS * cw * dpr);
  canvas.height = Math.ceil(ROWS * ch * dpr);
  ctx.scale(dpr, dpr);
  const { stops, ground } = paletteOf(seed, deep);
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, COLS * cw, ROWS * ch);
  ctx.font = font;
  ctx.textBaseline = "top";

  const pick = (shift: number, mod: number) => (seed >>> shift) % mod;
  const phase = (seed % 6283) / 1000;
  const scale = 0.7 + pick(12, 60) / 100;
  const lean = (pick(14, 2) ? 1 : -1) * (0.3 + pick(16, 50) / 100);
  const rough = 0.4 + pick(18, 50) / 100;
  for (let y = 0; y < ROWS; y++) {
    // Open swell, not the landing page's calm horizon.
    const near = 0.55 + 0.45 * (y / (ROWS - 1));
    const amp = 0.32 + 0.68 * near;
    const freq = (0.3 - 0.2 * near) * scale;
    ctx.globalAlpha = 0.55 + 0.45 * near;
    // One fillText per run of a band, not per cell.
    let run = "";
    let runBand = -1;
    let runX = 0;
    const flush = () => {
      if (run.trim()) {
        ctx.fillStyle = stops[runBand];
        ctx.fillText(run, runX * cw, y * ch);
      }
    };
    for (let x = 0; x < COLS; x++) {
      const h =
        Math.sin(x * freq + phase * 0.9 + y * lean) +
        rough * Math.sin(x * freq * 2.3 - phase * 1.35 + y * 0.29) +
        0.4 * Math.sin(x * freq * 0.45 + phase * 0.5 - y * 0.17);
      const n = Math.max(0, Math.min(0.999, 0.5 + (h / 2) * amp * 0.5));
      const band = n > FOAM ? 4 : Math.min(3, Math.floor((n / FOAM) * 4));
      const set = BANDS[band];
      const glyph = set[(x + y) % set.length];
      if (band !== runBand) {
        flush();
        run = "";
        runBand = band;
        runX = x;
      }
      run += glyph;
    }
    flush();
  }
  ctx.globalAlpha = 1;
}

/**
 * Dominant hue per decoded icon URL. The URLs are object URLs of decrypted art, so
 * this holds only a number per image and is dropped on logout with them.
 */
const iconHues = new BoundedMap<string, number | null>({ name: "discover:icon-hue", max: 512 });

/**
 * The dominant hue of an image: drawn small, each pixel's hue weighted by how
 * saturated and mid-bright it is, so a logo's colour wins over a white or black
 * ground. `null` for an image with no real colour.
 */
function sampleHue(img: HTMLImageElement): number | null {
  const c = document.createElement("canvas");
  c.width = c.height = 24;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, 24, 24);
  const px = ctx.getImageData(0, 0, 24, 24).data;
  let x = 0;
  let y = 0;
  let total = 0;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255;
    const g = px[i + 1] / 255;
    const b = px[i + 2] / 255;
    const a = px[i + 3] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    if (d < 0.08 || a < 0.5) continue;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const w = d * (1 - Math.abs(max + min - 1)) * a;
    x += Math.cos((h * Math.PI) / 3) * w;
    y += Math.sin((h * Math.PI) / 3) * w;
    total += w;
  }
  if (total <= 2) return null;
  return Math.round((((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360);
}

/** The icon's hue once it has been read, `undefined` until then or without an icon. */
function useIconHue(iconUrl: string | undefined): number | undefined {
  const [hue, setHue] = useState<number | null | undefined>(() => (iconUrl ? iconHues.get(iconUrl) : undefined));
  useEffect(() => {
    if (!iconUrl) {
      setHue(undefined);
      return;
    }
    const known = iconHues.get(iconUrl);
    if (known !== undefined) {
      setHue(known);
      return;
    }
    let live = true;
    const img = new Image();
    img.onload = () => {
      let found: number | null = null;
      try {
        found = sampleHue(img);
      } catch {
        // A tainted canvas (a cross-origin icon): fall back to the id's hue.
      }
      iconHues.set(iconUrl, found);
      if (live) setHue(found);
    };
    img.src = iconUrl;
    return () => {
      live = false;
    };
  }, [iconUrl]);
  return hue ?? undefined;
}

export const CommunitySea = memo(function CommunitySea({
  communityId,
  iconUrl,
  hue,
  className,
}: {
  communityId: string;
  /** The decoded icon, whose colour leads the palette; the id's hue stands in without one. */
  iconUrl?: string;
  /** A fixed base hue, over the icon's and the id's. */
  hue?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const iconHue = useIconHue(hue === undefined ? iconUrl : undefined);
  const deep = hue ?? iconHue ?? communityHue(communityId);
  useEffect(() => {
    if (ref.current) paint(ref.current, seedOf(communityId), deep);
  }, [communityId, deep]);
  return <canvas ref={ref} aria-hidden className={cn("size-full object-cover", className)} />;
});
