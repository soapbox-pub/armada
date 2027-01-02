/** NIP-30 custom emoji helpers. */

import { emojiTags, readRumorEmoji, type SealedEmoji } from "@/concord/lib/emojiSet";
import { parseAddr } from "@/lib/parseAddr";
import { CUSTOM_EMOJI_PATTERN, CUSTOM_EMOJI_REGEX } from "@/lib/shortcodePattern";

import type { CustomEmoji } from "@/hooks/useCustomEmojis";

const WHOLE_SHORTCODE = new RegExp(`^${CUSTOM_EMOJI_PATTERN}$`);

/** Checks if a string is a NIP-30 custom emoji shortcode (`:shortcode:` format). */
export function isCustomEmoji(content: string): boolean {
  return WHOLE_SHORTCODE.test(content);
}

/**
 * Whether a reaction key renders as a pill glyph: a resolved `:shortcode:`, or a
 * short unicode glyph (guards against junk like pasted URLs).
 */
export function isRenderableReactionKey(key: string, url?: string): boolean {
  if (isCustomEmoji(key)) return Boolean(url);
  if (!key) return false;
  if (/\s/.test(key) || /^\w+:\/\//.test(key) || /^(www\.|https?:)/i.test(key)) return false;
  // Real emoji (flags, ZWJ sequences) are at most a few code points.
  return [...key].length <= 8;
}

/** Custom emoji URL for a shortcode (with colons, e.g. `:soapbox:`) from an event's tags. */
export function getCustomEmojiUrl(shortcode: string, tags: string[][]): string | undefined {
  const name = shortcode.slice(1, -1);
  const emojiTag = tags.find(([tagName, tagShortcode]) => tagName === "emoji" && tagShortcode === name);
  return emojiTag?.[2];
}

/**
 * NIP-30 `["emoji", shortcode, url]` tags for each unique known `:shortcode:` in `content`.
 * A community emoji also carries the `imeta` with its keys (CORD-04 §11), only when
 * `sealed` says the event stays inside its Community's encryption; elsewhere it is skipped.
 */
export function collectEmojiTags(
  content: string,
  emojis: Array<{ shortcode: string; url: string; sealed?: SealedEmoji }>,
  opts: { sealed?: boolean } = {},
): string[][] {
  if (emojis.length === 0) return [];
  const emojiMap = new Map(emojis.filter((e) => opts.sealed || !e.sealed).map((e) => [e.shortcode, e]));
  const used = new Set<string>();
  // One `imeta` per image: two for one URL read as ambiguous, and every emoji on it as text.
  const described = new Set<string>();
  const tags: string[][] = [];
  for (const match of content.matchAll(CUSTOM_EMOJI_REGEX)) {
    const shortcode = match[1];
    const emoji = emojiMap.get(shortcode);
    if (emoji && !used.has(shortcode)) {
      used.add(shortcode);
      if (emoji.sealed) {
        const [tag, ...imeta] = emojiTags({ shortcode, image: emoji.sealed.pointer, m: emoji.sealed.m });
        tags.push(tag);
        if (!described.has(emoji.sealed.pointer.url)) {
          described.add(emoji.sealed.pointer.url);
          tags.push(...imeta);
        }
      } else {
        tags.push(["emoji", shortcode, emoji.url]);
      }
    }
  }
  return tags;
}

/**
 * The emoji a message's own tags carry, as palette entries for {@link collectEmojiTags}:
 * an edit keeps drawing them with the image and keys they were sent with, whatever the
 * palette holds now. One that reads as neither plain nor whole stays text.
 */
export function emojisCarriedBy(tags: readonly string[][]): Array<{ shortcode: string; url: string; sealed?: SealedEmoji }> {
  const { sealed, plain } = readRumorEmoji(tags);
  return [
    ...[...plain].map(([shortcode, url]) => ({ shortcode, url })),
    ...[...sealed.values()].map((e) => ({ shortcode: e.shortcode, url: e.pointer.url, sealed: e })),
  ];
}

export function buildEmojiMap(tags: string[][]): Map<string, string> {
  const map = new Map<string, string>();
  for (const tag of tags) {
    if (tag[0] === "emoji" && tag[1] && tag[2]) {
      map.set(tag[1], tag[2]);
    }
  }
  return map;
}

export interface CustomEmojiSection {
  /** `""` for list-inlined emojis, `"workspace"`, `"community"`, or the pack's coordinate. */
  key: string;
  source: "list" | "pack" | "workspace" | "community";
  /** Set for a pack section, and a community's (its name). */
  name?: string;
  emojis: CustomEmoji[];
}

/**
 * A palette split into picker sections, in palette order. A workspace's sets are
 * one section: each member names their own, so a per-set header would be theirs.
 */
export function paletteSections(emojis: CustomEmoji[]): CustomEmojiSection[] {
  const sections = new Map<string, CustomEmojiSection>();
  for (const e of emojis) {
    const source = e.sealed ? "community" : e.workspace ? "workspace" : e.packCoord ? "pack" : "list";
    const key = source === "community" || source === "workspace" ? source : (e.packCoord ?? "");
    let section = sections.get(key);
    if (!section) {
      const name =
        source === "pack" ? e.packName || parseAddr(key)?.identifier || undefined
        : source === "community" ? e.packName || undefined
        : undefined;
      sections.set(key, (section = { key, source, name, emojis: [] }));
    }
    section.emojis.push(e);
  }
  return [...sections.values()];
}

const PICKER_ID_PREFIX = "custom:";

/**
 * A custom emoji's id in emoji-mart, whose one table also holds the native set:
 * a pack's bare `heart` would replace ❤️ there, and picking it send the pack's image.
 */
export function customEmojiPickerId(shortcode: string): string {
  return PICKER_ID_PREFIX + shortcode;
}

/** The shortcode behind a {@link customEmojiPickerId}, or undefined for a native id. */
export function shortcodeOfPickerId(id: string): string | undefined {
  return id.startsWith(PICKER_ID_PREFIX) ? id.slice(PICKER_ID_PREFIX.length) : undefined;
}
