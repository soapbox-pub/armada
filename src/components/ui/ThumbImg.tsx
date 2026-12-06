import { useCallback, useEffect, useRef, useState, type ImgHTMLAttributes } from "react";

import { MotionImg } from "@/components/ui/MotionImg";
import { ThumbAnimation } from "@/components/ui/ThumbAnimation";
import { useImageThumb } from "@/hooks/useImageThumb";
import { observeIntersection } from "@/lib/sharedIntersection";

/** How far outside the viewport a `loading="lazy"` thumbnail starts loading. */
const LAZY_MARGIN = "400px";

/**
 * `<img>` shown downscaled to its own box (`lib/imageThumb.ts`), for images
 * drawn far below their natural size and cropped to cover it. The box is
 * measured once from a placeholder with the same classes, which is what starts
 * the fetch: with `loading="lazy"`, only once that placeholder nears the screen.
 *
 * Held still, the thumbnail is a still frame and the original plays on hover.
 *
 * `loops` caps an animation's loops each time it comes into view (see `ThumbAnimation`).
 *
 * `originalWhilePending` fills that placeholder with the original image, for an
 * image that is part of the text (a custom emoji in a name) and so must not be
 * missing while the shared queue reaches it.
 */
export function ThumbImg({
  src,
  className,
  style,
  originalWhilePending,
  loops,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & { originalWhilePending?: boolean; loops?: number }) {
  const lazy = props.loading === "lazy";
  const [box, setBox] = useState(0);
  const stopWatching = useRef<(() => void) | null>(null);
  const measure = useCallback((el: HTMLElement | null) => {
    stopWatching.current?.();
    stopWatching.current = null;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setBox(Math.max(el.offsetWidth, el.offsetHeight) || 64);
      return;
    }
    // Sized from the observer's report, not `offsetWidth`: read in this ref callback,
    // mid-commit, that forced a layout of the whole page being mounted. The first
    // report comes a frame later for every element, so an eager image takes it as is.
    const stop = observeIntersection(el, (entry) => {
      if (lazy && !entry.isIntersecting) return;
      stop();
      const { width, height } = entry.boundingClientRect;
      setBox(Math.round(Math.max(width, height)) || 64);
    }, LAZY_MARGIN);
    stopWatching.current = stop;
  }, [lazy]);
  useEffect(() => () => stopWatching.current?.(), []);
  const thumb = useImageThumb(src, box);
  if (thumb.pending) {
    return (
      <span ref={measure} aria-hidden className={className} style={{ ...style, display: "inline-block" }}>
        {originalWhilePending && src && (
          <MotionImg {...props} src={src} alt="" className="block size-full" style={{ objectFit: "contain", imageRendering: style?.imageRendering }} />
        )}
      </span>
    );
  }
  if (thumb.anim) return <ThumbAnimation anim={thumb.anim} className={className} style={style} alt={props.alt} title={props.title} loops={loops} />;
  return <MotionImg {...props} src={thumb.src} animatedSrc={src} className={className} style={style} />;
}
