import { useEffect } from "react";

import type { RefObject } from "react";

import { isIOS } from "@/lib/platform";

/** Longest slide this waits for before refreshing anyway (reduced motion fires no `transitionend`). */
const SETTLE_FALLBACK_MS = 400;

/**
 * Makes iOS WebKit rebuild `ref`'s native scroll view (a) once the sliding panel
 * holding it has come to rest after `active` turns on, and (b) each time its
 * content starts to overflow it. WebKit can keep the region from before the slide,
 * and a scroller created with nothing to scroll (a thread whose replies are still
 * loading on a cold start) may get no native scroll view when they arrive, so
 * swipes do nothing until some restyle (a tap) rebuilds it.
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
    const refresh = () => {
      undo?.();
      undo = refreshNativeScroller(el);
    };

    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(timer);
      refresh();
    };
    // Only the scroller's own ancestors move it; hover fades inside it don't count.
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target instanceof Node && e.target !== el && e.target.contains(el)) settle();
    };
    window.addEventListener("transitionend", onTransitionEnd);
    const timer = window.setTimeout(settle, SETTLE_FALLBACK_MS);

    let overflowing = overflows(el);
    const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      const now = overflows(el);
      if (now && !overflowing) refresh();
      overflowing = now;
    });
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);

    return () => {
      window.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(timer);
      ro?.disconnect();
      undo?.();
    };
  }, [ref, active, enabled]);
}

function overflows(el: HTMLElement): boolean {
  return el.scrollHeight - el.clientHeight > 1;
}

/**
 * Takes `el` out of overflow scrolling for one rendered frame, so WebKit drops
 * its scrolling node and builds a fresh one. Returns a function that restores it at once.
 */
export function refreshNativeScroller(el: HTMLElement): () => void {
  const top = el.scrollTop;
  const prev = el.style.overflowY;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    el.style.overflowY = prev;
    // Writes made meanwhile (pinning to a grown bottom) stand; only a reset is undone.
    if (el.scrollTop === 0 && top > 0) el.scrollTop = top;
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
