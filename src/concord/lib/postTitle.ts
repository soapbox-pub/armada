/** A titled post's `subject` (CORD-03 §3). A leaf: the fold, the Roster rules and the service worker all read it. */

import { KIND_MESSAGE } from "@/concord/lib/kinds";

/** The NIP-14 tag a titled post carries. */
export const SUBJECT_TAG = "subject";

/** Title cap (wider than the 64-byte name cap), UTF-8 bytes (CORD-03 §3). */
export const SUBJECT_MAX_BYTES = 256;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function utf8Len(s: string): number {
  return encoder.encode(s).length;
}

/** Cut to at most `maxBytes` of UTF-8 without splitting a code point. */
export function truncateUtf8(s: string, maxBytes: number): string {
  const bytes = encoder.encode(s);
  if (bytes.length <= maxBytes) return s;
  let end = maxBytes;
  // Back up over continuation bytes (10xxxxxx) so we cut on a boundary.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return decoder.decode(bytes.subarray(0, end));
}

/** A received title: one line, blank reads as none, over-long is truncated, never dropped. */
export function readTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const title = raw.replace(/\s+/g, " ").trim();
  if (!title) return undefined;
  return utf8Len(title) > SUBJECT_MAX_BYTES ? truncateUtf8(title, SUBJECT_MAX_BYTES).trimEnd() : title;
}

/** The post's title, or undefined if not a titled post. Kind 9 only (a 1111 is a comment). */
export function subjectOf(msg: { kind: number; tags: string[][] }): string | undefined {
  if (msg.kind !== KIND_MESSAGE) return undefined;
  return readTitle(msg.tags.find((t) => t[0] === SUBJECT_TAG)?.[1]);
}

/** Whether a message is a titled post (a kind 9 with a usable subject). */
export function isTitledPost(msg: { kind: number; tags: string[][] }): boolean {
  return subjectOf(msg) !== undefined;
}
