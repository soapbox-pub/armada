import { useCallback, useEffect, useRef, useState } from "react";

import { emojify } from "@/components/chat/emojify";
import { useDecryptedImageState } from "@/concord/hooks/useDecryptedImage";
import { EMOJI_IMAGE_READ, type SealedEmoji } from "@/concord/lib/emojiSet";
import { useSealedEmoji } from "@/concord/lib/sealedEmoji";
import { observeIntersection } from "@/lib/sharedIntersection";
import { cn } from "@/lib/utils";
import { useImageFallback } from "@/hooks/useBlossomCandidates";
import { buildEmojiMap } from "@/lib/customEmoji";
import { isLocalNetworkUrl } from "@/lib/sanitizeUrl";
import { ThumbImg } from "@/components/ui/ThumbImg";

const PIXEL_ART_MAX = 16;
/** How far off screen a community emoji starts to decrypt. */
const NEAR_SCREEN = "600px";

interface CustomEmojiImgProps {
  name: string;
  url: string;
  className?: string;
  /** Rendered when the image fails (default: nothing, not a broken icon; a community emoji's `:name:`). */
  fallback?: React.ReactNode;
  /** Plays even while media is held still: the user opened it to see it. */
  animate?: boolean;
  /**
   * The keys this emoji's own message or reaction carried (CORD-04 §11). Without them only
   * the open Community's Emoji Set is asked (`sealedEmoji.ts`), never another message.
   */
  sealed?: SealedEmoji;
}

/**
 * A NIP-30 custom emoji; pixelated scaling at ≤16×16 natural size. Loops for as
 * long as it is on screen, unlike an avatar (`AVATAR_LOOPS`): the animation is the content.
 * A community emoji (CORD-04 §11) is fetched, decrypted and hash-checked, never shown by URL.
 */
export function CustomEmojiImg({
  name,
  url,
  className = "inline h-[1.2em] w-[1.2em] object-contain align-text-bottom",
  fallback,
  animate = false,
  sealed: carried,
}: CustomEmojiImgProps) {
  const [pixelated, setPixelated] = useState(false);
  const fromSet = useSealedEmoji(carried ? undefined : url);
  const sealed = carried ?? fromSet;
  // Decrypted only near the screen: a timeline isn't virtualized, and an image is held while mounted.
  const [near, setNear] = useState(false);
  const stopWatching = useRef<() => void>(undefined);
  const watch = useCallback((el: HTMLSpanElement | null) => {
    stopWatching.current?.();
    stopWatching.current = undefined;
    if (!el) return;
    const stop = observeIntersection(el, (entry) => {
      if (!entry.isIntersecting) return;
      stop();
      setNear(true);
    }, NEAR_SCREEN);
    stopWatching.current = stop;
  }, []);
  useEffect(() => () => stopWatching.current?.(), []);
  const { src: decrypted, failed: unreadable } = useDecryptedImageState(sealed && near ? sealed.pointer : undefined, EMOJI_IMAGE_READ);
  // Usually Blossom blobs: try the viewer's other servers first.
  const { src: plainSrc, onError, failed } = useImageFallback(sealed ? undefined : url);
  const src = sealed ? decrypted ?? undefined : plainSrc;

  const handleLoad = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (img.naturalWidth > 0 && img.naturalWidth <= PIXEL_ART_MAX && img.naturalHeight <= PIXEL_ART_MAX) {
      setPixelated(true);
    }
  }, []);

  // Never render loopback/private URLs: they trigger Chrome's Local Network
  // Access prompt for every viewer. Policy-held emoji also show the fallback.
  // One that won't decrypt is the text it stands for.
  if (sealed && unreadable) return <>{fallback ?? `:${name}:`}</>;
  // Still decrypting: hold the emoji's place rather than reflow the line when it lands. A
  // block, so its size applies: an empty inline box is 0×0 on a line of its own, which
  // no observer ever reports on screen (an emoji-only message).
  if (sealed && !src) return <span ref={watch} aria-hidden className={cn(className, "inline-block")} />;
  if ((!sealed && failed) || !src || isLocalNetworkUrl(url)) return <>{fallback ?? null}</>;

  const style = pixelated ? { imageRendering: "pixelated" as const } : undefined;
  if (animate) {
    return <img src={src} alt={`:${name}:`} title={`:${name}:`} className={className} style={style} decoding="async" onLoad={handleLoad} onError={sealed ? undefined : onError} />;
  }

  return (
    <ThumbImg
      src={src}
      alt={`:${name}:`}
      title={`:${name}:`}
      className={className}
      style={style}
      loading="lazy"
      decoding="async"
      onLoad={handleLoad}
      onError={sealed ? undefined : onError}
      originalWhilePending
    />
  );
}

interface EmojifiedTextProps {
  children: string;
  tags: string[][];
  imgClassName?: string;
}

/** Renders text with NIP-30 custom emoji shortcodes replaced by inline images. */
export function EmojifiedText({ children, tags, imgClassName }: EmojifiedTextProps) {
  const emojiMap = buildEmojiMap(tags);
  if (emojiMap.size === 0) return <>{children}</>;
  return <>{emojify(children, emojiMap, imgClassName)}</>;
}
