import { useCallback, useRef } from "react";

import type { Ref, RefCallback } from "react";

/**
 * Fades a scroller's edge where content runs past it: `data-fade-top` /
 * `data-fade-bottom` on the element, masked by `.scroll-fade` (index.css). Written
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

function watch(el: HTMLElement): () => void {
  let frame = 0;
  const measure = () => {
    frame = 0;
    // 1px of slack: fractional scroll positions never quite reach the end.
    toggle(el, "data-fade-top", el.scrollTop > 1);
    toggle(el, "data-fade-bottom", el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  measure();
  el.addEventListener("scroll", schedule, { passive: true });
  const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
  ro?.observe(el);
  for (const child of Array.from(el.children)) ro?.observe(child);
  // Rows mount and unmount as a list loads; their height is what moves the end.
  const mo = typeof MutationObserver === "undefined" ? undefined : new MutationObserver((records) => {
    for (const r of records) for (const n of Array.from(r.addedNodes)) if (n instanceof Element) ro?.observe(n);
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
