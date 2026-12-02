import type { ReactNode } from "react";

/** The tile a dialog or setup step opens with: its icon on a cut, primary-tinted 64px tile. */
export function DialogGlyph({ children }: { children: ReactNode }) {
  return (
    <div className="flex size-16 shrink-0 items-center justify-center clip-corner-lg bg-primary/15 text-primary [&_svg]:size-7">
      {children}
    </div>
  );
}
