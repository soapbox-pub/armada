import { useEffect, useRef, type ReactNode } from "react";

import { rememberEmbedHeight, seenEmbedHeight } from "@/components/chat/imageDims";
import { useEmbedLiveness } from "@/hooks/useEmbedLiveness";

import { getBackgroundThemeMode } from "@/lib/colorUtils";
import { cn } from "@/lib/utils";
import { useIntl } from "@/i18n";

interface TweetEmbedProps {
  tweetId: string;
  className?: string;
  /** Shown instead when the frame never renders (blocked or unavailable). */
  fallback: ReactNode;
  /** Shown over the top of the frame's box until it reports having rendered. */
  pending?: ReactNode;
}

/**
 * Direct iframe to `platform.twitter.com/embed/Tweet.html` (`dnt=true`, no
 * scripts), since X starves OG/oEmbed. Resized via `twttr.private.resize`.
 * Theme is read once (the iframe only re-themes on reload), which also keeps
 * this mountable without an AppProvider.
 */
export function TweetEmbed({ tweetId, className, fallback, pending }: TweetEmbedProps) {
  const intl = useIntl();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { failed, alive, markAlive, onLoad } = useEmbedLiveness(iframeRef);

  const resolvedTheme = getBackgroundThemeMode();

  const params = new URLSearchParams({
    id: tweetId,
    dnt: "true",
    theme: resolvedTheme,
  });

  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.origin !== "https://platform.twitter.com") return;
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;

      const wrapper = (e.data as Record<string, unknown> | undefined)?.["twttr.embed"] as
        | { method?: string; params?: Array<{ height?: number }> }
        | undefined;
      if (!wrapper || typeof wrapper !== "object") return;
      markAlive();

      if (wrapper.method === "twttr.private.resize") {
        const height = wrapper.params?.[0]?.height;
        if (typeof height === "number" && height > 0) {
          iframeRef.current.style.height = `${height}px`;
          rememberEmbedHeight(`tweet:${tweetId}`, height);
        }
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [markAlive, tweetId]);

  if (failed) return fallback;

  return (
    <div
      className={cn("relative max-w-md overflow-hidden", className)}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Over the frame's box rather than above it, so its reporting in moves nothing. */}
      {!alive && pending && <div className="absolute inset-x-0 top-0">{pending}</div>}
      <iframe
        ref={iframeRef}
        src={`https://platform.twitter.com/embed/Tweet.html?${params}`}
        title={intl.formatMessage({ id: "tweetEmbed.title", defaultMessage: "Tweet" })}
        className="w-full border-0"
        // A height seen earlier this session is reserved, so a remount doesn't grow into it.
        style={{ minHeight: 250, height: seenEmbedHeight(`tweet:${tweetId}`) }}
        scrolling="no"
        allowFullScreen
        loading="lazy"
        onLoad={onLoad}
        sandbox="allow-scripts allow-same-origin allow-popups"
      />
    </div>
  );
}
