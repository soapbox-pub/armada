/**
 * A Radix layer closes on an outside `pointerdown` and hands pointer events back
 * to the page before `pointerup`, so the click that follows lands on whatever is
 * under the pointer (a channel row opens it, a link card its link). Swallow that
 * one click; the next press disarms it, so a press that never becomes a click
 * can't eat a later one.
 */
export function swallowNextClick(): void {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    disarm();
  };
  const disarm = () => {
    document.removeEventListener("click", swallow, true);
    document.removeEventListener("pointerdown", disarm, true);
  };
  document.addEventListener("click", swallow, true);
  document.addEventListener("pointerdown", disarm, true);
}

/**
 * While a menu is open, a primary press outside every open menu only closes it: armed
 * on our own capture-phase `pointerdown`, since Radix reports a TOUCH outside press only
 * from the click itself, after the page has acted on it. A press on a menu trigger is left
 * alone so it can still open its own menu (some toggle on click).
 */
export function guardOutsidePresses(): () => void {
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    if (!document.querySelector('[role="menu"][data-state="open"]')) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[role="menu"], [aria-haspopup="menu"]')) return;
    swallowNextClick();
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  return () => document.removeEventListener("pointerdown", onPointerDown, true);
}
