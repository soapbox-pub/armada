import { EyeOff } from "lucide-react";
import { useState } from "react";

import { cn } from "@/lib/utils";
import { FormattedMessage, useIntl } from "@/i18n";

import type { ReactNode } from "react";

interface SpoilerProps {
  children: ReactNode;
  /** It has more than text in it, of which nothing is mounted, or loaded, while it is covered. */
  block?: boolean;
  /** Whether it is uncovered, when that is kept outside, as for the parts of one spoiler. */
  revealed?: boolean;
  onReveal?: () => void;
}

/** Discord-style `||spoiler||`: covered until clicked. */
export function Spoiler({ children, block = false, revealed: shown, onReveal }: SpoilerProps) {
  const [ownRevealed, setOwnRevealed] = useState(false);
  const revealed = shown ?? ownRevealed;
  const setRevealed = onReveal ?? (() => setOwnRevealed(true));
  const intl = useIntl();
  if (block) {
    if (revealed) return <div>{children}</div>;
    return (
      <button
        type="button"
        aria-label={intl.formatMessage({ id: "spoiler.reveal", defaultMessage: "Reveal spoiler" })}
        onClick={(e) => {
          e.stopPropagation();
          setRevealed();
        }}
        className="my-1 flex items-center gap-1.5 rounded-lg bg-foreground/20 px-3 py-2 text-xs font-bold tracking-wide transition-colors hover:bg-foreground/30 touch:min-h-11 touch:px-4"
      >
        <EyeOff className="size-3.5" />
        <FormattedMessage id="lightbox.spoiler" defaultMessage="SPOILER" />
      </button>
    );
  }
  return (
    <span
      role={revealed ? undefined : "button"}
      tabIndex={revealed ? undefined : 0}
      aria-label={revealed ? undefined : intl.formatMessage({ id: "spoiler.reveal", defaultMessage: "Reveal spoiler" })}
      // Capture, and its content takes no pointer events while covered: the first
      // click reveals, rather than following a link or opening a profile inside.
      onClickCapture={(e) => {
        if (revealed) return;
        e.preventDefault();
        e.stopPropagation();
        setRevealed();
      }}
      onKeyDown={(e) => {
        if (revealed) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setRevealed();
        }
      }}
      className={cn(
        "rounded px-0.5 transition-colors [box-decoration-break:clone] [-webkit-box-decoration-break:clone]",
        revealed
          ? "bg-foreground/10"
          : "bg-foreground/20 hover:bg-foreground/30 text-transparent cursor-pointer select-none [&_*]:pointer-events-none [&_*]:!text-transparent [&_*]:!bg-transparent [&_*]:!border-transparent [&_img]:invisible",
      )}
    >
      {children}
    </span>
  );
}
