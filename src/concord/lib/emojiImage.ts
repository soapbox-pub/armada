/**
 * Fit a picked image to an emoji before it is encrypted (CORD-04 §11): a still is
 * redrawn at most {@link EMOJI_EDGE} px on a side (dropping its metadata), a GIF is
 * shrunk frame by frame, and anything still past the writer's 256 KiB cap is refused.
 */

import { EMOJI_IMAGE_MAX_BYTES, isEmojiMime, type EmojiMime } from "@/concord/lib/emojiSet";
import { sniffImageMime } from "@/concord/lib/image";
import { t } from "@/i18n";
import { isAnimatedImage, METADATA_SCAN_BYTES } from "@/lib/imageMetadata";
import { runGifCrop } from "@/lib/runGifCrop";

/** The longest edge an emoji is stored at. */
export const EMOJI_EDGE = 128;

function tooBig(): Error {
  return new Error(t({ id: "emojiImage.tooBig", defaultMessage: "This image is too large for an emoji, even when shrunk." }));
}

function unreadable(): Error {
  return new Error(t({ id: "emojiImage.unreadable", defaultMessage: "This image couldn't be read." }));
}

export async function prepareEmojiImage(file: Blob): Promise<{ blob: Blob; mime: EmojiMime }> {
  const head = new Uint8Array(await file.slice(0, METADATA_SCAN_BYTES).arrayBuffer());
  const mime = sniffImageMime(head);
  if (!isEmojiMime(mime)) {
    throw new Error(t({ id: "emojiImage.unsupported", defaultMessage: "Emoji must be PNG, GIF, WebP or JPEG images." }));
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw unreadable();
  });
  try {
    const { width, height } = bitmap;
    const fits = width <= EMOJI_EDGE && height <= EMOJI_EDGE;
    if (isAnimatedImage(mime, head)) {
      // A canvas keeps one frame, so an animation is shrunk in place or sent as it is.
      if (fits && file.size <= EMOJI_IMAGE_MAX_BYTES) return { blob: file, mime };
      if (mime === "image/gif") {
        const shrunk = await runGifCrop(file, { x: 0, y: 0, width, height }, EMOJI_EDGE);
        if (shrunk && shrunk.size <= EMOJI_IMAGE_MAX_BYTES) return { blob: shrunk, mime };
      }
      throw tooBig();
    }
    const scale = Math.min(1, EMOJI_EDGE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw unreadable();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw unreadable();
    if (png.size > EMOJI_IMAGE_MAX_BYTES) throw tooBig();
    return { blob: png, mime: "image/png" };
  } finally {
    bitmap.close();
  }
}
