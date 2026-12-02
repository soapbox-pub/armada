import { cn } from "@/lib/utils";

import type { ReactNode } from "react";

/**
 * A divider with a label in its middle ("or", a day, "Past releases"): two 1px rules
 * in the neutral divider colour around small caps.
 */
export function LabelledRule({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <span aria-hidden className="h-px flex-1 bg-chrome-divider" />
      {children != null && children !== false && (
        <span className="shrink-0 text-2xs font-medium uppercase tracking-wider text-muted-foreground">{children}</span>
      )}
      <span aria-hidden className="h-px flex-1 bg-chrome-divider" />
    </div>
  );
}
