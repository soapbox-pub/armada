import { useCallback, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface LazyContextMenu {
  open: boolean;
  /** Where the last right-click landed; `null` until the first one. */
  point: { x: number; y: number } | null;
  setOpen: (open: boolean) => void;
  onContextMenu: (event: React.MouseEvent) => void;
}

/**
 * Right-click menu whose Radix root is built on first right-click, as a SIBLING
 * of the row anchored at the pointer: a per-row ContextMenu would mount a Popper
 * per row plus a second render pass.
 */
export function useLazyContextMenu(): LazyContextMenu {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [open, setOpen] = useState(false);

  const onContextMenu = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      setPoint({ x: event.clientX, y: event.clientY });
      setOpen(true);
    },
    [setOpen],
  );

  return { open, point, setOpen, onContextMenu };
}

/**
 * An outside press closes the menu on `pointerdown`, which hands pointer events
 * back to the page before `pointerup`, so the click that follows would land on
 * whatever is under the pointer (a link card opens its link, an image its
 * lightbox). Swallow that one click; the next press disarms it, so a press that
 * never becomes a click can't eat a later one.
 */
function swallowNextClick() {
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

/** Anchored at the click point, placed like Radix's context menu. Latched once built so closing animates. */
export function LazyContextMenuContent({
  menu,
  className,
  collisionPadding,
  onCloseAutoFocus,
  children,
}: {
  menu: LazyContextMenu;
  className?: string;
  collisionPadding?: number | Partial<Record<"top" | "right" | "bottom" | "left", number>>;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  const { point, open, setOpen } = menu;
  // Held through the exit animation: dropping it repositions the closing menu, which jumps.
  const paddingRef = useRef(collisionPadding);
  if (open) paddingRef.current = collisionPadding;
  if (!point) return null;
  return createPortal(
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden
          tabIndex={-1}
          style={{ position: "fixed", left: point.x, top: point.y, width: 0, height: 0, pointerEvents: "none" }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="start"
        sideOffset={2}
        collisionPadding={paddingRef.current}
        // Inert while closing: Radix items focus on pointermove and would steal focus
        // from where the action put it.
        className={cn("data-[state=closed]:pointer-events-none", className)}
        // Only close: the outside click must not also activate what it lands on.
        onPointerDownOutside={(event) => {
          if (event.detail.originalEvent.button === 0) swallowNextClick();
        }}
        // Never return focus to the invisible anchor.
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          event.preventDefault();
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>,
    document.body,
  );
}
