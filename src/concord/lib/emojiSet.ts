/**
 * The Emoji Set (CORD-04 §11): one per Community, vsk 19 at `emojiLocator(community_id)`.
 * The edition holds only a pointer to an encrypted list; each image is its own encrypted
 * blob, so the Control Plane stays small however many emoji there are.
 */

import type { ImageReadOptions } from "@/concord/lib/image";
import type { ImagePointer } from "@/concord/lib/types";
import { CUSTOM_EMOJI_REGEX } from "@/lib/shortcodePattern";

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

/**
 * How a community emoji's image is read: within the reader cap, as one of §11's four
 * formats, and kept for the session only. Messages carry them from any member, so the
 * icon's cap and the lasting content-addressed cache would let one message fill both.
 */
export const EMOJI_IMAGE_READ: ImageReadOptions = { maxBytes: EMOJI_IMAGE_READ_MAX, persist: false, mimes: EMOJI_MIMES };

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

function imetaFields(tag: readonly string[]): Map<string, string> {
  const fields = new Map<string, string>();
  for (const part of tag.slice(1)) {
    const i = part.indexOf(" ");
    if (i > 0 && !fields.has(part.slice(0, i))) fields.set(part.slice(0, i), part.slice(i + 1));
  }
  return fields;
}

/** At most this many encrypted emoji are read from one message; the rest stay text. */
export const EMOJI_PER_MESSAGE_MAX = 64;
const EMOJI_URL_MAX = 2048;

/**
 * A rumor's emoji by shortcode. One whose URL no `imeta` describes is plain NIP-30;
 * one a single `imeta` describes with every field is sealed; any other an `imeta`
 * names is `rejected` and stays the text as written (CORD-04 §11), so a reader
 * must not fill it from elsewhere either.
 */
export function readRumorEmoji(tags: readonly string[][]): { sealed: Map<string, SealedEmoji>; plain: Map<string, string>; rejected: Set<string> } {
  const sealed = new Map<string, SealedEmoji>();
  const plain = new Map<string, string>();
  const rejected = new Set<string>();
  let described: Map<string, Map<string, string>[]> | undefined;
  for (const tag of tags) {
    if (tag[0] !== "emoji") continue;
    const [, shortcode, url] = tag;
    if (!shortcode || !url || sealed.has(shortcode) || plain.has(shortcode) || rejected.has(shortcode)) continue;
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
    const f = metas.length === 1 ? metas[0] : undefined;
    const pointer = { url, key: f?.get("decryption-key") ?? "", nonce: f?.get("decryption-nonce") ?? "", hash: f?.get("ox") ?? "" };
    const m = f?.get("m");
    const whole =
      f !== undefined &&
      f.get("encryption-algorithm") === "aes-gcm" &&
      isEmojiMime(m) &&
      isEmojiPointer(pointer) &&
      SHORTCODE.test(shortcode) &&
      url.length <= EMOJI_URL_MAX &&
      sealed.size < EMOJI_PER_MESSAGE_MAX;
    if (whole) sealed.set(shortcode, { shortcode, pointer, m });
    else rejected.add(shortcode);
  }
  return { sealed, plain, rejected };
}

/**
 * The URLs a rumor's encrypted emoji are fetched from: an `imeta` describing one is
 * never an attachment (CORD-04 §11). Only emoji that read as encrypted count, or an
 * emoji tag could hide a real attachment by naming its URL.
 */
export function emojiImetaUrls(tags: readonly string[][]): Set<string> {
  return new Set([...readRumorEmoji(tags).sealed.values()].map((e) => e.pointer.url));
}

/**
 * `tags` for an event leaving a Community's encryption: every emoji an `imeta`
 * describes goes, with that `imeta`, since its keys ride only inside the Community
 * (CORD-04 §11), and an ambiguous one may carry them too. Its text stays, as the
 * shortcode; plain NIP-30 emoji and attachments are kept.
 */
export function withoutSealedEmoji(tags: readonly string[][]): string[][] {
  const named = new Set(tags.filter((t) => t[0] === "emoji" && t[2]).map((t) => t[2]));
  const urlOf = (t: readonly string[]) => imetaFields(t).get("url") ?? "";
  const keyed = new Set(tags.filter((t) => t[0] === "imeta" && named.has(urlOf(t))).map(urlOf));
  if (keyed.size === 0) return [...tags];
  return tags.filter((t) => !(t[0] === "emoji" && keyed.has(t[2])) && !(t[0] === "imeta" && keyed.has(urlOf(t))));
}

/**
 * A message's tags once an edit applies: its emoji are the edit's, then the original's
 * for shortcodes the edit doesn't name. One the edit names is drawn as the edit says, or
 * as text if the edit's tags for it don't read (CORD-04 §11); the rest as before, so an
 * edit from a client that tags only some emoji, or none, loses none of them. With the
 * edited `text`, an emoji it no longer shows is dropped. Only emoji that read are taken
 * from the edit, each `imeta` rebuilt, none whose image is one of the original's
 * attachments, and none past a message's cap, whose `imeta` would read as an attachment.
 */
export function withEditedEmoji(original: readonly string[][], edit: readonly string[][], text?: string): string[][] {
  const changed = readRumorEmoji(edit);
  const named = new Set([...changed.sealed.keys(), ...changed.plain.keys(), ...changed.rejected]);
  if (named.size === 0) return [...original];
  const before = readRumorEmoji(original);
  const urlOf = (t: readonly string[]) => imetaFields(t).get("url") ?? "";
  const drawn = emojiImetaUrls(original);
  const kept = original.filter((t) => t[0] !== "emoji" && !(t[0] === "imeta" && drawn.has(urlOf(t))));
  const attachments = new Set(kept.filter((t) => t[0] === "imeta").map(urlOf));
  const shown = text === undefined ? undefined : new Set([...text.matchAll(CUSTOM_EMOJI_REGEX)].map((m) => m[1]));
  const carried = (code: string) => !named.has(code) && (shown === undefined || shown.has(code));
  // The edit's first: what the author last chose comes before the cap, and its image's `imeta`.
  const plain = new Map<string, string>();
  const sealed = new Map<string, SealedEmoji>();
  for (const [code, url] of changed.plain) if (!attachments.has(url)) plain.set(code, url);
  for (const [code, e] of changed.sealed) if (!attachments.has(e.pointer.url)) sealed.set(code, e);
  for (const [code, url] of before.plain) if (carried(code)) plain.set(code, url);
  for (const [code, e] of before.sealed) if (carried(code)) sealed.set(code, e);
  const out = [...kept, ...[...plain].map(([code, url]) => ["emoji", code, url])];
  // One `imeta` per image: two for one URL read as ambiguous.
  const described = new Set<string>();
  for (const e of [...sealed.values()].slice(0, EMOJI_PER_MESSAGE_MAX)) {
    const [tag, imeta] = emojiTags({ shortcode: e.shortcode, image: e.pointer, m: e.m });
    out.push(tag);
    if (!described.has(e.pointer.url)) {
      described.add(e.pointer.url);
      out.push(imeta);
    }
  }
  return out;
}
