import { useRef, type PointerEvent, type RefObject } from "react";

import { useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

interface TextareaResizeHandleProps {
  /** The edge it sits on: dragging away from the field grows it. */
  edge: "top" | "bottom";
  /** The field whose height a drag starts from. */
  targetRef: RefObject<HTMLElement | null>;
  /** The tallest a drag may make the field, read when the drag starts. */
  maxHeight: () => number;
  /** A height chosen by dragging, or null to go back to the automatic size. */
  onResize: (height: number | null) => void;
  className?: string;
}

/**
 * A grip along one edge of a text field that sets its height by dragging,
 * double-click going back to the automatic size. Pointer only: on touch the
 * field keeps growing with its text, and a thin edge would steal scrolls.
 */
export function TextareaResizeHandle({ edge, targetRef, maxHeight, onResize, className }: TextareaResizeHandleProps) {
  const intl = useIntl();
  const drag = useRef<{ y: number; height: number; max: number } | null>(null);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = targetRef.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, height: el.getBoundingClientRect().height, max: maxHeight() };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const delta = edge === "top" ? start.y - e.clientY : e.clientY - start.y;
    onResize(Math.round(Math.min(Math.max(start.height + delta, 0), start.max)));
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={intl.formatMessage({ id: "textareaResizeHandle.label", defaultMessage: "Resize text box" })}
      title={intl.formatMessage({
        id: "textareaResizeHandle.hint",
        defaultMessage: "Drag to resize · double-click to reset",
      })}
      data-resize-handle={edge}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onResize(null)}
      className={cn(
        "group absolute inset-x-0 z-10 flex h-2 cursor-ns-resize touch-none select-none justify-center touch:hidden",
        edge === "top" ? "items-start" : "items-end",
        className,
      )}
    >
      <span className="mx-auto h-1 w-10 rounded-full bg-muted-foreground/20 transition-colors group-hover:bg-muted-foreground/50 group-active:bg-muted-foreground/60" />
    </div>
  );
}
