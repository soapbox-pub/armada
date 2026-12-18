import type { NostrRumor } from "@/lib/nostrRumor";

/**
 * A private emoji pack is a kind-30030 set whose descriptive tags (name, cover,
 * emojis) are a NIP-51 private-items payload, NIP-44 encrypted to its author in
 * `content`; only its `d` is in the open. Sharing it moves those tags into the
 * open event at the same coordinate, so references to it keep working.
 */

/**
 * A decrypted NIP-51 payload as tags, keeping only arrays of strings. Throws only
 * on unparseable JSON, so a payload from a looser client keeps its valid entries.
 */
export function parsePrivateTags(decrypted: string): string[][] {
  const parsed: unknown = JSON.parse(decrypted);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((t): t is string[] => Array.isArray(t) && t.every((v) => typeof v === "string"))
    .map((t) => [...t]);
}

/** A NIP-44 v2 payload: base64, 132 characters at least. Other text in `content` is not one. */
const NIP44_PAYLOAD = /^[A-Za-z0-9+/]{130,}={0,2}$/;

/** Whether a pack carries a NIP-51 private payload, which only its author can read. */
export function emojiPackHasPrivateContent(event: NostrRumor): boolean {
  const content = event.content.trim();
  return content.length >= 132 && NIP44_PAYLOAD.test(content);
}

/**
 * A pack with its decrypted tags merged in, so the name/emoji readers see one
 * shape. A VIEW: never stored or published, since its id doesn't commit to them.
 */
export function mergePrivatePackTags(event: NostrRumor, privateTags: string[][]): NostrRumor {
  return { ...event, tags: [...event.tags, ...privateTags.filter(([n]) => n !== "d")] };
}

/**
 * The `d` of a new private pack: random, as it is the one part left in the open
 * (on the event and in the 10030 list), where a slug of the name would leak it.
 */
export function privatePackIdentifier(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `pack-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
