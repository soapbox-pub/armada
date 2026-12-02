// One row look for every menu: Radix dropdown/context menus and the panel a sidebar
// header unfolds. A row's highlight is lit by Radix's data-highlighted, or by hover/focus
// on a plain button (`.menu-row` in index.css).

export const MENU_ITEM =
  "relative flex cursor-default select-none items-center gap-2 menu-row clip-corner whitespace-nowrap px-2 py-1.5 touch:py-3 text-sm outline-none transition-colors focus:bg-foreground/[0.08] data-[disabled]:pointer-events-none data-[disabled]:opacity-50";

/** The same row as a plain button (no Radix): hover lights it too. */
export const MENU_BUTTON = `${MENU_ITEM} w-full text-left cursor-pointer hover:bg-foreground/[0.08] focus-visible:bg-foreground/[0.08] disabled:pointer-events-none disabled:opacity-50`;

export const MENU_DESTRUCTIVE = "text-destructive focus:text-destructive hover:bg-destructive/10 focus-visible:bg-destructive/10";

export const MENU_SEPARATOR = "mx-2 my-1 h-px bg-foreground/10";
