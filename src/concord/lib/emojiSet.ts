/**
 * The Emoji Set (CORD-04 §11): one per Community, vsk 19 at `emojiLocator(community_id)`.
 * The edition holds only a pointer to an encrypted list; each image is its own encrypted
 * blob, so the Control Plane stays small however many emoji there are.
 */

import type { ImagePointer } from "@/concord/lib/types";

/** A reader keeps the first 500 entries that stand. */
export const EMOJI_SET_CAP = 500;

export const EMOJI_MIMES = ["image/png", "image/gif", "image/webp", "image/jpeg"] as const;
export type EmojiMime = (typeof EMOJI_MIMES)[number];

/** Writer caps, before encryption. */
export const EMOJI_IMAGE_MAX_BYTES = 256 * 1024;
export const EMOJI_LIST_MAX_BYTES = 512 * 1024;

/** Reader caps, on the blob as fetched. */
export const EMOJI_IMAGE_READ_MAX = 512 * 1024;
export const EMOJI_LIST_READ_MAX = 1024 * 1024;

const SHORTCODE = /^[0-9A-Za-z_-]{1,32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX32 = /^[0-9a-f]{32}$/;

export interface EmojiEntry {
  shortcode: string;
  image: ImagePointer;
  m: EmojiMime;
  /** The entry as carried, so an edit round-trips fields this client doesn't know. */
  raw: Record<string, unknown>;
}

export interface EmojiList {
  entries: EmojiEntry[];
  /** The list object as carried, for the same round-trip. */
  raw: Record<string, unknown>;
}

/** The edition's content: the list's pointer, or none for an empty set. */
export interface EmojiSetContent {
  set: ImagePointer | undefined;
  raw: Record<string, unknown>;
}

export const EMPTY_EMOJI_LIST: EmojiList = Object.freeze({ entries: [], raw: {} }) as EmojiList;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isEmojiShortcode(v: unknown): v is string {
  return typeof v === "string" && SHORTCODE.test(v);
}

export function isEmojiMime(v: unknown): v is EmojiMime {
  return typeof v === "string" && (EMOJI_MIMES as readonly string[]).includes(v);
}

/** §11's pointer: a `url` string and the key, nonce and hash in 64, 32 and 64 lowercase hex digits. */
export function isEmojiPointer(v: unknown): v is ImagePointer {
  if (!isPlainObject(v)) return false;
  return typeof v.url === "string" && v.url !== ""
    && typeof v.key === "string" && HEX64.test(v.key)
    && typeof v.nonce === "string" && HEX32.test(v.nonce)
    && typeof v.hash === "string" && HEX64.test(v.hash);
}

/** A shortcode suggested by a file's name: its stem in the shortcode alphabet. */
export function shortcodeFromName(name: string): string {
  const stem = name.replace(/\.[^.]*$/, "").replace(/[^0-9A-Za-z_-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
  return stem.slice(0, 32).replace(/[_-]+$/, "") || "emoji";
}

/** `base`, or `base_2`, `base_3`, … cut to fit, whichever no taken shortcode has. */
export function uniqueShortcode(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const suffix = `_${i}`;
    const candidate = base.slice(0, 32 - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

function pointerOf(v: ImagePointer): ImagePointer {
  return { url: v.url, key: v.key, nonce: v.nonce, hash: v.hash };
}

/** An edition's content; one that isn't an object, or whose `set` isn't a pointer, reads as an empty set. */
export function parseEmojiSetContent(content: string): EmojiSetContent {
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    return { set: undefined, raw: {} };
  }
  if (!isPlainObject(v)) return { set: undefined, raw: {} };
  return { set: isEmojiPointer(v.set) ? pointerOf(v.set) : undefined, raw: v };
}

/**
 * A decrypted list. One that isn't an object holding an `emoji` array reads as empty; an
 * entry that breaks the form or repeats a kept shortcode is dropped alone.
 */
export function parseEmojiList(text: string): EmojiList {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return EMPTY_EMOJI_LIST;
  }
  if (!isPlainObject(v) || !Array.isArray(v.emoji)) return EMPTY_EMOJI_LIST;
  const entries: EmojiEntry[] = [];
  const seen = new Set<string>();
  for (const e of v.emoji) {
    if (entries.length >= EMOJI_SET_CAP) break;
    if (!isPlainObject(e) || !isEmojiShortcode(e.shortcode) || !isEmojiMime(e.m) || !isEmojiPointer(e.image)) continue;
    if (seen.has(e.shortcode)) continue;
    seen.add(e.shortcode);
    entries.push({ shortcode: e.shortcode, image: pointerOf(e.image), m: e.m, raw: e });
  }
  return { entries, raw: v };
}

export function encodeEmojiList(list: EmojiList): string {
  return JSON.stringify({
    ...list.raw,
    emoji: list.entries.map((e) => ({
      ...e.raw,
      shortcode: e.shortcode,
      image: { ...(isPlainObject(e.raw.image) ? e.raw.image : {}), ...e.image },
      m: e.m,
    })),
  });
}

/** The edition content naming `set`, carrying the head's other fields over; no pointer, an empty set. */
export function encodeEmojiSetContent(raw: Record<string, unknown>, set: ImagePointer | undefined): string {
  const rest: Record<string, unknown> = { ...raw };
  delete rest.set;
  return JSON.stringify(set ? { ...rest, set: pointerOf(set) } : rest);
}

/** The NIP-30 tag and the `imeta` that carry one of the set's emoji in a rumor. */
export function emojiTags(entry: Pick<EmojiEntry, "shortcode" | "image" | "m">): string[][] {
  const { url, key, nonce, hash } = entry.image;
  return [
    ["emoji", entry.shortcode, url],
    [
      "imeta",
      `url ${url}`,
      `m ${entry.m}`,
      "encryption-algorithm aes-gcm",
      `decryption-key ${key}`,
      `decryption-nonce ${nonce}`,
      `ox ${hash}`,
    ],
  ];
}

/** An emoji a rumor carries the keys to: show it only after decrypting and matching `hash`. */
export interface SealedEmoji {
  shortcode: string;
  pointer: ImagePointer;
  m: EmojiMime;
}

function imetaFields(tag: string[]): Map<string, string> {
  const fields = new Map<string, string>();
  for (const part of tag.slice(1)) {
    const i = part.indexOf(" ");
    if (i > 0 && !fields.has(part.slice(0, i))) fields.set(part.slice(0, i), part.slice(i + 1));
  }
  return fields;
}

/**
 * A rumor's emoji by shortcode. One whose URL a single `imeta` describes with every field
 * is sealed; one no `imeta` describes, or one claiming no encryption, is plain NIP-30;
 * any other stays text.
 */
export function readRumorEmoji(tags: readonly string[][]): { sealed: Map<string, SealedEmoji>; plain: Map<string, string> } {
  const sealed = new Map<string, SealedEmoji>();
  const plain = new Map<string, string>();
  let described: Map<string, Map<string, string>[]> | undefined;
  for (const tag of tags) {
    if (tag[0] !== "emoji") continue;
    const [, shortcode, url] = tag;
    if (!shortcode || !url || sealed.has(shortcode) || plain.has(shortcode)) continue;
    if (!described) {
      described = new Map();
      for (const t of tags) {
        if (t[0] !== "imeta") continue;
        const fields = imetaFields(t);
        const u = fields.get("url");
        if (u) described.set(u, [...(described.get(u) ?? []), fields]);
      }
    }
    const metas = described.get(url);
    if (!metas) {
      plain.set(shortcode, url);
      continue;
    }
    if (metas.length !== 1) continue;
    const f = metas[0];
    if (!f.has("encryption-algorithm") && !f.has("decryption-key")) {
      plain.set(shortcode, url);
      continue;
    }
    const pointer = { url, key: f.get("decryption-key") ?? "", nonce: f.get("decryption-nonce") ?? "", hash: f.get("ox") ?? "" };
    const m = f.get("m");
    if (f.get("encryption-algorithm") !== "aes-gcm" || !isEmojiMime(m) || !isEmojiPointer(pointer)) continue;
    sealed.set(shortcode, { shortcode, pointer, m });
  }
  return { sealed, plain };
}

/** The URLs of a rumor's `imeta` tags that describe its emoji: never attachments (CORD-04 §11). */
export function emojiImetaUrls(tags: readonly string[][]): Set<string> {
  const urls = new Set<string>();
  for (const t of tags) if (t[0] === "emoji" && t[2]) urls.add(t[2]);
  return urls;
}
