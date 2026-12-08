import { EyeOff } from "lucide-react";

import { cn } from "@/lib/utils";
import { FormattedMessage, useIntl } from "@/i18n";

/**
 * On the covered media itself, not a backdrop-filter on the cover: Remove blur
 * (which the OS's reduced motion turns on) strips every backdrop-filter, and a
 * spoiler must stay hidden. Scaled so the blur's faded edges fall outside the box.
 */
export const SPOILER_MEDIA_CLASS = "blur-2xl scale-150";

/**
 * Spoiler cover inside the media's `relative` box; the reveal click does nothing
 * else. A span, not a button, since the covered image is usually a button. It
 * only tints and labels: the media under it carries {@link SPOILER_MEDIA_CLASS}.
 */
export function MediaSpoilerCover({ onReveal, compact = false }: { onReveal: () => void; compact?: boolean }) {
  const intl = useIntl();
  const reveal = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onReveal();
  };
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={intl.formatMessage({ id: "lightbox.revealSpoiler", defaultMessage: "Reveal spoiler" })}
      onClick={reveal}
      // Swallow the press so long-press menus and video handlers never see it.
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") reveal(e);
      }}
      className="absolute inset-0 z-10 flex cursor-pointer items-center justify-center bg-black/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span
        className={cn(
          "flex items-center gap-1.5 rounded-full bg-black/70 font-bold tracking-wide text-white",
          compact ? "px-2 py-0.5 text-3xs" : "px-3 py-1 text-xs",
        )}
      >
        {!compact && <EyeOff className="size-3.5" />}
        <FormattedMessage id="lightbox.spoiler" defaultMessage="SPOILER" />
      </span>
    </span>
  );
}
