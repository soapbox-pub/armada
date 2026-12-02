import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** Tiles are 16:9. */
const TILE_ASPECT = 16 / 9;

export type HeroSize = "xl" | "lg" | "md" | "sm" | "xs";

/**
 * Column count + tile size that fits `count` 16:9 tiles in the box with the
 * largest tiles (tiles shrink rather than scroll).
 */
export function fitGrid(
  count: number,
  width: number,
  height: number,
  gap: number,
): { cols: number; tileW: number; tileH: number } {
  if (count <= 0 || width <= 0 || height <= 0) {
    return { cols: 1, tileW: 0, tileH: 0 };
  }
  let best = { cols: 1, tileW: 0, tileH: 0 };
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const cellW = (width - gap * (cols - 1)) / cols;
    const cellH = (height - gap * (rows - 1)) / rows;
    if (cellW <= 0 || cellH <= 0) continue;
    let tileW = cellW;
    let tileH = tileW / TILE_ASPECT;
    if (tileH > cellH) {
      tileH = cellH;
      tileW = tileH * TILE_ASPECT;
    }
    if (tileW > best.tileW) best = { cols, tileW, tileH };
  }
  return best;
}

/**
 * Element content-box size via ResizeObserver. A callback ref, since the grid
 * container remounts on focus/theater toggles.
 */
export function useElementSize<T extends HTMLElement>() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observerRef = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observerRef.current?.disconnect();
    if (!el) {
      observerRef.current = null;
      return;
    }
    // Seed synchronously; the ResizeObserver callback is async.
    const rect = el.getBoundingClientRect();
    setSize({ width: rect.width, height: rect.height });
    const ro = new ResizeObserver(([entry]) => {
      const box = entry.contentRect;
      setSize({ width: box.width, height: box.height });
    });
    ro.observe(el);
    observerRef.current = ro;
  }, []);
  return [ref, size] as const;
}

export const DOCKED_MIN = 220;
/** Only applies in a column too short for `DOCKED_MIN` plus the reserve. */
export const DOCKED_FLOOR = 140;
/** Room left for the rest of the chat column: header, a few messages, the composer. */
export const CHAT_RESERVE = 320;

/** The drawn docked height: the stored preference clamped to the chat column. */
export function dockedHeightFor(pref: number, columnHeight: number, fallbackMax: number): number {
  const ceiling = columnHeight > 0 ? columnHeight - CHAT_RESERVE : fallbackMax;
  const max = Math.max(DOCKED_FLOOR, ceiling);
  return Math.min(Math.max(pref, Math.min(DOCKED_MIN, max)), max);
}

/** Marks the slot the stage is reparented into; the slot's parent is the chat column. */
export const CALL_STAGE_SLOT_ATTR = "data-call-stage-slot";

/** Height of the chat column holding the stage's slot, or 0 while unmeasured. */
export function useStageColumnHeight<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [height, setHeight] = useState(0);
  const observed = useRef<HTMLElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  // Every render: reparenting the stage host gives no signal.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const column = el?.closest(`[${CALL_STAGE_SLOT_ATTR}]`)?.parentElement ?? null;
    if (column === observed.current) return;
    observer.current?.disconnect();
    observer.current = null;
    observed.current = column;
    if (!column) {
      setHeight(0);
      return;
    }
    setHeight(column.clientHeight);
    const ro = new ResizeObserver(() => setHeight(column.clientHeight));
    ro.observe(column);
    observer.current = ro;
  });
  useEffect(
    () => () => {
      observer.current?.disconnect();
      observer.current = null;
      observed.current = null;
    },
    [],
  );
  return [setEl, height] as const;
}

/**
 * Avatars shrink as the room fills, so a group call stays one compact cluster.
 * A desktop chat pane is wide enough to keep a group large.
 */
export function heroSize(count: number, theater: boolean, wide: boolean): HeroSize {
  if (theater) return count <= 4 ? "xl" : count <= 9 ? "lg" : "md";
  if (wide) return count <= 6 ? "lg" : "md";
  return count <= 2 ? "md" : count <= 4 ? "sm" : "xs";
}
