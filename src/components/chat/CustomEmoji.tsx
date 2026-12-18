import { useCallback, useState } from "react";

import { emojify } from "@/components/chat/emojify";
import { useDecryptedImage } from "@/concord/hooks/useDecryptedImage";
import { useSealedEmoji } from "@/concord/lib/sealedEmoji";
import { useImageFallback } from "@/hooks/useBlossomCandidates";
import { buildEmojiMap } from "@/lib/customEmoji";
import { isLocalNetworkUrl } from "@/lib/sanitizeUrl";
import { ThumbImg } from "@/components/ui/ThumbImg";

const PIXEL_ART_MAX = 16;

interface CustomEmojiImgProps {
  name: string;
  url: string;
  className?: string;
  /** Rendered when the image fails (default: nothing, not a broken icon). */
  fallback?: React.ReactNode;
  /** Plays even while media is held still: the user opened it to see it. */
  animate?: boolean;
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
  fallback = null,
  animate = false,
}: CustomEmojiImgProps) {
  const [pixelated, setPixelated] = useState(false);
  const sealed = useSealedEmoji(url);
  const decrypted = useDecryptedImage(sealed?.pointer);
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
  // Still decrypting: hold the emoji's place rather than reflow the line when it lands.
  if (sealed && !src) return <span aria-hidden className={className} />;
  if ((!sealed && failed) || !src || isLocalNetworkUrl(url)) return <>{fallback}</>;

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
