/**
 * Which emoji URLs are encrypted, and the keys to them (CORD-04 §11), learned from the
 * open Community's Emoji Set only, for what draws an emoji by its URL alone (the
 * composer, a picker, a reaction sent from the palette). A message's emoji are drawn
 * with the keys that message carries: learned from messages, any member, or a stranger
 * in a DM, could repaint a set's emoji for everyone. The keys open community images,
 * so the map is bounded and cleared on logout.
 */

import { useSyncExternalStore } from "react";

import type { SealedEmoji } from "@/concord/lib/emojiSet";
import { BoundedMap } from "@/lib/boundedMap";

const sealedByUrl = new BoundedMap<string, SealedEmoji>({
  name: "sealedEmoji",
  max: 4096,
  maxSize: 2_000_000,
  sizeOf: (e) => e.pointer.url.length + e.shortcode.length + 200,
});
const listeners = new Set<() => void>();
let notifyQueued = false;

/** Deferred: a render may learn emoji, and must not update another component while it runs. */
function notify(): void {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const listener of listeners) listener();
  });
}

/** From an Emoji Set the user holds; set again each time, so the open set is the last evicted. */
export function rememberSealedEmoji(emoji: Iterable<SealedEmoji>): void {
  let added = false;
  for (const e of emoji) {
    added ||= !sealedByUrl.peek(e.pointer.url);
    sealedByUrl.set(e.pointer.url, e);
  }
  if (added) notify();
}

export function sealedEmojiFor(url: string | undefined): SealedEmoji | undefined {
  return url ? sealedByUrl.peek(url) : undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The keys to the emoji at `url`, once anything has shown them; undefined for a plain one. */
export function useSealedEmoji(url: string | undefined): SealedEmoji | undefined {
  return useSyncExternalStore(subscribe, () => sealedEmojiFor(url), () => undefined);
}
