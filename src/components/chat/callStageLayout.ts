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

/**
 * The drawn docked height: the stored preference clamped to the chat column,
 * less whatever the app stage takes from the same column.
 */
export function dockedHeightFor(pref: number, columnHeight: number, fallbackMax: number, appHeight = 0): number {
  const ceiling = columnHeight > 0 ? columnHeight - CHAT_RESERVE - appHeight : fallbackMax;
  const max = Math.max(DOCKED_FLOOR, ceiling);
  return Math.min(Math.max(pref, Math.min(DOCKED_MIN, max)), max);
}

/** The stage header and its top margin, around the app's own content. */
export const APP_STAGE_CHROME = 56;
/** The app keeps this much content height (it scrolls inside) in a column too short for more. */
export const APP_CONTENT_MIN = 96;

/**
 * Tallest the open app's content may draw, or null while the column is
 * unmeasured. A docked call stage keeps its floor, so the two fit together.
 */
export function appStageMaxFor(columnHeight: number, callPresent: boolean): number | null {
  if (columnHeight <= 0) return null;
  const room = columnHeight - CHAT_RESERVE - APP_STAGE_CHROME - (callPresent ? DOCKED_FLOOR : 0);
  return Math.max(APP_CONTENT_MIN, room);
}

/** Marks the slot the stage is reparented into; the slot's parent is the chat column. */
export const CALL_STAGE_SLOT_ATTR = "data-call-stage-slot";
/** Marks the slot the open app's stage portals into; it shares the column with the call stage. */
export const APP_STAGE_SLOT_ATTR = "data-app-stage-slot";

const STAGE_SLOT_SELECTOR = `[${CALL_STAGE_SLOT_ATTR}],[${APP_STAGE_SLOT_ATTR}]`;

export type ColumnShare = {
  /** Height of the chat column, or 0 while unmeasured. */
  columnHeight: number;
  /** Whether the column holds a call stage slot. */
  callPresent: boolean;
  /** Height the open app's stage slot takes, or 0 with no app open. */
  appHeight: number;
};

const UNMEASURED: ColumnShare = { columnHeight: 0, callPresent: false, appHeight: 0 };

function slotChild(column: HTMLElement, attr: string): HTMLElement | null {
  for (const child of Array.from(column.children)) {
    if (child instanceof HTMLElement && child.hasAttribute(attr)) return child;
  }
  return null;
}

/**
 * Measures the chat column around a stage slot, and which stages share it.
 * The ref goes on, or inside, either slot.
 */
export function useColumnShare<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [share, setShare] = useState(UNMEASURED);
  const observed = useRef<HTMLElement | null>(null);
  const stop = useRef<(() => void) | null>(null);
  // Every render: reparenting the stage host gives no signal.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const column = el?.closest(STAGE_SLOT_SELECTOR)?.parentElement ?? null;
    if (column === observed.current) return;
    stop.current?.();
    stop.current = null;
    observed.current = column;
    if (!column) {
      setShare(UNMEASURED);
      return;
    }
    let watchedApp: HTMLElement | null = null;
    const measure = () => {
      const app = slotChild(column, APP_STAGE_SLOT_ATTR);
      if (app !== watchedApp) {
        if (watchedApp) ro.unobserve(watchedApp);
        if (app) ro.observe(app);
        watchedApp = app;
      }
      const next: ColumnShare = {
        columnHeight: column.clientHeight,
        callPresent: slotChild(column, CALL_STAGE_SLOT_ATTR) !== null,
        appHeight: app ? app.getBoundingClientRect().height : 0,
      };
      setShare((prev) =>
        prev.columnHeight === next.columnHeight &&
        prev.callPresent === next.callPresent &&
        prev.appHeight === next.appHeight
          ? prev
          : next,
      );
    };
    const ro = new ResizeObserver(measure);
    const mo = new MutationObserver(measure);
    ro.observe(column);
    mo.observe(column, { childList: true });
    measure();
    stop.current = () => {
      ro.disconnect();
      mo.disconnect();
    };
  });
  useEffect(
    () => () => {
      stop.current?.();
      stop.current = null;
      observed.current = null;
    },
    [],
  );
  return [setEl, share] as const;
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

/**
 * A stage tile as far as hiding goes. `self` is our own card (camera or avatar),
 * `ownShare` our own screen share; a hidden share is a video tile that stays.
 */
export interface StageTileFlags {
  video: boolean;
  self: boolean;
  ownShare: boolean;
}

/**
 * Drops tiles without video. Only applies while someone else shows video;
 * otherwise a call where just our camera or share is on would be left with
 * nothing but ourselves. `canHide` says whether the toggle would change anything.
 */
export function filterNonVideoTiles<T extends StageTileFlags>(
  tiles: readonly T[],
  hide: boolean,
): { tiles: readonly T[]; canHide: boolean } {
  const canHide =
    tiles.some((t) => !t.video) && tiles.some((t) => t.video && !t.self && !t.ownShare);
  return { tiles: hide && canHide ? tiles.filter((t) => t.video) : tiles, canHide };
}
