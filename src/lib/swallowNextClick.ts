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
 * A dialog a menu row opened (a role's access review) is portalled after the menu and
 * is the top layer, so Radix leaves the menu open under it and the press is the dialog's.
 * A dialog the menu was opened from comes before it, or holds it.
 */
function inDialogAbove(target: Element, menus: Element[]): boolean {
  const dialog = target.closest('[role="dialog"], [role="alertdialog"]');
  return !!dialog && menus.every(
    (menu) => !dialog.contains(menu) && (menu.compareDocumentPosition(dialog) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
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
    const menus = [...document.querySelectorAll('[role="menu"][data-state="open"]')];
    if (menus.length === 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[role="menu"], [aria-haspopup="menu"]')) return;
    if (target && inDialogAbove(target, menus)) return;
    swallowNextClick();
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  return () => document.removeEventListener("pointerdown", onPointerDown, true);
}
