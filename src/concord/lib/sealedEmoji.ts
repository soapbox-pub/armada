/**
 * Which emoji URLs are encrypted, and the keys to them (CORD-04 §11), learned from the
 * Emoji Set and from the rumors that carry them, so whatever draws an emoji by its URL
 * (a reaction chip, the composer, a picker) can decrypt it. The keys open community
 * images, so the map is bounded and cleared on logout.
 */

import { useSyncExternalStore } from "react";

import type { SealedEmoji } from "@/concord/lib/emojiSet";
import { BoundedMap } from "@/lib/boundedMap";

const sealedByUrl = new BoundedMap<string, SealedEmoji>({ name: "sealedEmoji", max: 4096 });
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

export function rememberSealedEmoji(emoji: Iterable<SealedEmoji>): void {
  let added = false;
  for (const e of emoji) {
    if (sealedByUrl.peek(e.pointer.url)) continue;
    sealedByUrl.set(e.pointer.url, e);
    added = true;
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
