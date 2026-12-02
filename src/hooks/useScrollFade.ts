import { useCallback, useRef } from "react";

import type { Ref, RefCallback } from "react";

/**
 * Fades a scroller's edge where content runs past it: `data-fade-top` /
 * `data-fade-bottom` on the element, drawn by `.scroll-fade` (index.css). Written
 * to the DOM directly, so scrolling never re-renders the list. Pass the returned
 * ref to the scroller (through {@link useMergedRefs} when it has another) and give it
 * the `scroll-fade` class.
 */
export function useScrollFade<T extends HTMLElement>(): RefCallback<T> {
  const cleanup = useRef<(() => void) | undefined>(undefined);
  return useCallback((el: T | null) => {
    cleanup.current?.();
    cleanup.current = el ? watch(el) : undefined;
  }, []);
}

const MAX_OBSERVED_CHILDREN = 16;

function watch(el: HTMLElement): () => void {
  let frame = 0;
  // The overlays' sticky insets stop at the padding, so it is published for the CSS
  // to cancel. Read on mount and when the scroller's own box changes (a breakpoint
  // moving its padding changes its content box), never per scrolled frame.
  let padsStale = true;
  const measure = () => {
    frame = 0;
    if (padsStale) {
      padsStale = false;
      const style = getComputedStyle(el);
      setVar(el, "--fade-pad-top", style.paddingTop);
      setVar(el, "--fade-pad-bottom", style.paddingBottom);
    }
    // 1px of slack: fractional scroll positions never quite reach the end.
    toggle(el, "data-fade-top", el.scrollTop > 1);
    toggle(el, "data-fade-bottom", el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  measure();
  el.addEventListener("scroll", schedule, { passive: true });
  const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver((entries) => {
    if (entries.some((e) => e.target === el)) padsStale = true;
    schedule();
  });
  ro?.observe(el);
  // A child's own growth (an image loading) moves the end too, so the first few are
  // watched: a scroller's content wrapper or its sections. A long list's rows are
  // not each observed (thousands of members); their adds/removes reach the
  // MutationObserver below.
  const observed = new Set<Element>();
  const observe = (n: Node) => {
    if (!ro || !(n instanceof Element) || observed.size >= MAX_OBSERVED_CHILDREN) return;
    observed.add(n);
    ro.observe(n);
  };
  for (const child of Array.from(el.children)) observe(child);
  const mo = typeof MutationObserver === "undefined" ? undefined : new MutationObserver((records) => {
    for (const r of records) {
      for (const n of Array.from(r.removedNodes)) {
        if (n instanceof Element && observed.delete(n)) ro?.unobserve(n);
      }
      for (const n of Array.from(r.addedNodes)) observe(n);
    }
    schedule();
  });
  mo?.observe(el, { childList: true });
  return () => {
    if (frame) cancelAnimationFrame(frame);
    el.removeEventListener("scroll", schedule);
    ro?.disconnect();
    mo?.disconnect();
  };
}

function setVar(el: HTMLElement, name: string, value: string) {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

function toggle(el: HTMLElement, name: string, on: boolean) {
  if (el.hasAttribute(name) !== on) el.toggleAttribute(name, on);
}

/**
 * One stable ref callback feeding several refs (object or callback). Stable while
 * the refs are, so React doesn't detach and re-attach the element every render.
 */
export function useMergedRefs<T>(...refs: Array<Ref<T> | undefined>): RefCallback<T> {
  return useCallback((value: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(value);
      else if (ref) (ref as { current: T | null }).current = value;
    }
    // The refs are the deps, element-wise: a spread list the rule can't read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, refs);
}
