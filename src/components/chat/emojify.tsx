import { CustomEmojiImg } from "@/components/chat/CustomEmoji";
import { EmojiSourcePopover } from "@/components/chat/EmojiSourcePopover";
import type { SealedEmoji } from "@/concord/lib/emojiSet";
import { sealedEmojiFor } from "@/concord/lib/sealedEmoji";
import { CUSTOM_EMOJI_PATTERN } from "@/lib/shortcodePattern";

import type { ReactNode } from "react";

const SHORTCODE_REGEX = new RegExp(CUSTOM_EMOJI_PATTERN, "g");

/**
 * Replace `:shortcode:` with custom emoji images. `clickable` opens the source
 * pack popover (off for compact previews). `authorPubkey` lets an unknown pack
 * resolve over the author's relays (see `useEmojiSource`). `sealed`: the community
 * emoji the message itself carries, drawn with its own keys (CORD-04 §11).
 */
export function emojify(
  text: string,
  emojiMap: Map<string, string>,
  imgClassName?: string,
  clickable = false,
  authorPubkey?: string,
  sealed?: ReadonlyMap<string, SealedEmoji>,
): ReactNode[] {
  if (emojiMap.size === 0) return [text];

  const result: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  SHORTCODE_REGEX.lastIndex = 0;

  while ((match = SHORTCODE_REGEX.exec(text)) !== null) {
    const [fullMatch, shortcode] = match;
    const url = emojiMap.get(shortcode);

    if (!url) continue;
    const carried = sealed?.get(shortcode);

    if (match.index > lastIndex) {
      result.push(text.substring(lastIndex, match.index));
    }

    result.push(
      // A community emoji has no public pack to look up or add (CORD-04 §11).
      clickable && !carried && !sealedEmojiFor(url) ? (
        <EmojiSourcePopover
          key={`emoji-${match.index}`}
          name={shortcode}
          url={url}
          imgClassName={imgClassName}
          authorPubkey={authorPubkey}
        />
      ) : (
        <CustomEmojiImg
          key={`emoji-${match.index}`}
          name={shortcode}
          url={url}
          className={imgClassName}
          sealed={carried}
        />
      ),
    );

    lastIndex = match.index + fullMatch.length;
  }

  if (lastIndex < text.length) {
    result.push(text.substring(lastIndex));
  }

  return result.length > 0 ? result : [text];
}
