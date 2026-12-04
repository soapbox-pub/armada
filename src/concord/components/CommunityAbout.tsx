import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * A community's description, clamped to three lines with Show more/less.
 * Renders nothing for an empty description.
 */
export function CommunityAbout({ description }: { description: string | undefined }) {
  const intl = useIntl();
  const text = description?.trim();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  const measure = useCallback(() => {
    const el = textRef.current;
    // While expanded the clamp is off, so keep the last answer.
    if (el && !expanded) setOverflowing(el.scrollHeight > el.clientHeight + 1);
  }, [expanded]);

  useLayoutEffect(measure, [measure, text]);

  // The panel's width changes with the drawer and the resize handle.
  useEffect(() => {
    const el = textRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, text]);

  useEffect(() => setExpanded(false), [text]);

  if (!text) return null;

  return (
    <section
      aria-label={intl.formatMessage({ id: "communityAbout.label", defaultMessage: "About this community" })}
      className="clip-corner-lg bg-foreground/[0.04] px-3 py-2"
    >
      <p
        ref={textRef}
        className={cn(
          "whitespace-pre-wrap break-words text-xs touch:text-sm leading-snug text-muted-foreground",
          !expanded && "line-clamp-3",
        )}
      >
        {text}
      </p>
      {(overflowing || expanded) && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="mt-0.5 text-xs touch:text-sm font-semibold text-primary hover:underline touch:py-1"
        >
          {expanded ? (
            <FormattedMessage id="communityAbout.showLess" defaultMessage="Show less" />
          ) : (
            <FormattedMessage id="communityAbout.showMore" defaultMessage="Show more" />
          )}
        </button>
      )}
    </section>
  );
}
