import type React from "react";

/** Finger travel past this between down and up is a scroll, not a pick. */
export const MENU_TAP_SLOP_PX = 10;

let pending: { pointerId: number; x: number; y: number } | null = null;
let releaseClickGuard: (() => void) | null = null;

/**
 * Swallow the `click` that ends the press which picked. The pick closes the
 * menu, so the browser dispatches that click to whatever is now under the
 * pointer — an image or a thread in the timeline would open. Keyboard clicks
 * (`detail` 0) pass, and a new press ends the guard.
 *
 * There is no time limit: a busy page delivers the click arbitrarily late, and
 * its `timeStamp` can't tell, being the release's in Chromium but the dispatch's
 * in WebKit and Gecko. Any other pointer click has a `pointerdown` before it.
 */
function swallowTrailingClick() {
  releaseClickGuard?.();
  const onClick = (e: MouseEvent) => {
    if (e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
    release();
  };
  const release = () => {
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("pointerdown", release, true);
    if (releaseClickGuard === release) releaseClickGuard = null;
  };
  window.addEventListener("click", onClick, true);
  window.addEventListener("pointerdown", release, true);
  releaseClickGuard = release;
}

/**
 * Pointer handlers for a row in a menu floating over the composer.
 *
 * Pointer-down is always `preventDefault`ed so the composer keeps focus (and the
 * on-screen keyboard stays up). A mouse picks on press; a finger or pen picks on
 * release, so a drag can scroll the list — the browser fires `pointercancel`
 * when it takes the gesture for panning, and a release past the slop is dropped.
 * The click that follows a pick is swallowed so it can't reach what lay beneath.
 */
export function menuPickHandlers(onPick: () => void) {
  return {
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      if (e.pointerType === "touch" || e.pointerType === "pen") {
        pending = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
        return;
      }
      if (e.button > 0) return; // secondary/middle press
      swallowTrailingClick();
      onPick();
    },
    onPointerUp: (e: React.PointerEvent) => {
      const start = pending;
      if (!start || start.pointerId !== e.pointerId) return;
      pending = null;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > MENU_TAP_SLOP_PX) return;
      swallowTrailingClick();
      onPick();
    },
    onPointerCancel: (e: React.PointerEvent) => {
      if (pending?.pointerId === e.pointerId) pending = null;
    },
  };
}
