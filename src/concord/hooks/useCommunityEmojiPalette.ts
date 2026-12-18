import { useMemo } from "react";

import { useControlFold } from "@/concord/hooks/useControlPlane";
import { useEmojiSet } from "@/concord/hooks/useEmojiSet";
import { rememberSealedEmoji } from "@/concord/lib/sealedEmoji";
import type { Community } from "@/concord/lib/types";
import type { CustomEmoji } from "@/hooks/useCustomEmojis";

const EMPTY: CustomEmoji[] = [];

/** The open Community's Emoji Set as palette entries, each carrying the keys to its image (CORD-04 §11). */
export function useCommunityEmojiPalette(community: Community | undefined): CustomEmoji[] {
  const { entries } = useEmojiSet(community);
  const { data: folded } = useControlFold(community);
  // The pickers head the section with the Community's name.
  const name = folded?.metadata?.name || community?.name;
  return useMemo(() => {
    if (entries.length === 0) return EMPTY;
    const palette = entries.map((e): CustomEmoji => ({
      shortcode: e.shortcode,
      url: e.image.url,
      packName: name,
      sealed: { shortcode: e.shortcode, pointer: e.image, m: e.m },
    }));
    rememberSealedEmoji(palette.flatMap((p) => (p.sealed ? [p.sealed] : [])));
    return palette;
  }, [entries, name]);
}
