import { useEffect } from "react";

import type { RefObject } from "react";

import { isIOS } from "@/lib/platform";

/** Longest slide this waits for before refreshing anyway (reduced motion fires no `transitionend`). */
const SETTLE_FALLBACK_MS = 400;

/**
 * Once a sliding panel holding `ref`'s scroller has come to rest after `active`
 * turns on, makes iOS WebKit rebuild the scroller's native scroll view. Its
 * UI-side scrolling tree can keep the region from before the slide (offscreen,
 * under an ancestor's `pointer-events: none`) until something repaints, so
 * touches fall through to whatever scrolls underneath.
 */
export function useRefreshScrollerOnSettle(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  enabled: boolean = isIOS(),
): void {
  useEffect(() => {
    const el = ref.current;
    if (!active || !enabled || !el) return;
    let undo: (() => void) | undefined;
    const settle = () => {
      window.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(timer);
      if (!undo) undo = refreshNativeScroller(el);
    };
    // Only the scroller's own ancestors move it; hover fades inside it don't count.
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target instanceof Node && e.target !== el && e.target.contains(el)) settle();
    };
    window.addEventListener("transitionend", onTransitionEnd);
    const timer = window.setTimeout(settle, SETTLE_FALLBACK_MS);
    return () => {
      window.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(timer);
      undo?.();
    };
  }, [ref, active, enabled]);
}

/**
 * Takes `el` out of overflow scrolling for one rendered frame, so WebKit drops
 * its scrolling node and builds a fresh one, then restores it at the same offset.
 * Returns a function that restores it at once.
 */
export function refreshNativeScroller(el: HTMLElement): () => void {
  const top = el.scrollTop;
  const prev = el.style.overflowY;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    el.style.overflowY = prev;
    if (el.scrollTop !== top) el.scrollTop = top;
  };
  el.style.overflowY = "hidden";
  // Two frames: a frame callback runs before that frame's render, so restoring in
  // the first would leave the hidden state never committed to the layer tree.
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(restore);
  });
  return () => {
    cancelAnimationFrame(frame);
    restore();
  };
}
