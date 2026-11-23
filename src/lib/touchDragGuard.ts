/**
 * Cancels native HTML5 drags on touch. On Android a long-press on an `<img>` or
 * `<a>` makes Chromium hand the drag to the OS (`View.startDragAndDrop`), whose
 * shadow is a system surface: if that drag never ends it floats over every app
 * and the lock screen and swallows all touch input until the phone restarts.
 * Armada starts no HTML5 drags of its own (reordering uses pointer events), so
 * on touch nothing is lost; a desktop mouse keeps dragging images out.
 */

let installed = false;

/** Install the capture-phase guard (once). `native` is the Capacitor runtime. */
export function installTouchDragGuard(native: boolean): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const coarse = window.matchMedia?.("(pointer: coarse)");
  window.addEventListener(
    "dragstart",
    (e) => {
      if (native || coarse?.matches) e.preventDefault();
    },
    true,
  );
}
