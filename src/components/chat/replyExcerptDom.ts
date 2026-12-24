import { useSyncExternalStore } from "react";

import { excerptToSend } from "@/lib/replyExcerpt";

/** Marks a row's own message text, the only part a reply can quote from. */
export const QUOTABLE_ATTR = "data-reply-quotable";

function quotableHost(node: Node): Element | null | undefined {
  return (node instanceof Element ? node : node.parentElement)?.closest(`[${QUOTABLE_ATTR}]`);
}

/** The highlighted text of message `id`'s body, when the selection lies inside it. */
export function selectedExcerpt(id: string, content: string): string | undefined {
  const selection = typeof document === "undefined" ? null : document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  const host = quotableHost(range.startContainer);
  if (!host || host !== quotableHost(range.endContainer)) return undefined;
  if (host.closest("[data-event-id]")?.getAttribute("data-event-id") !== id) return undefined;
  return excerptToSend(content, selection.toString());
}

// The excerpt of the newest Reply pick, read by the composer for the parent it
// is replying to. One entry, so it can't grow; cleared on logout.
let pending: { id: string; text: string | undefined } | undefined;
const listeners = new Set<() => void>();

export function noteReplyExcerpt(id: string, text: string | undefined): void {
  pending = { id, text };
  for (const listener of listeners) listener();
}

export function clearReplyExcerpt(): void {
  pending = undefined;
  disarmExcerptHighlight();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The excerpt picked with Reply on `parentId`, if that was the latest pick. */
export function usePendingReplyExcerpt(parentId: string | undefined): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => (parentId && pending?.id === parentId ? pending.text : undefined),
    () => undefined,
  );
}

const HIGHLIGHT_NAME = "reply-excerpt";
const ARM_MS = 20_000;
let armed: { id: string; text: string; until: number } | undefined;
let clearTimer: ReturnType<typeof setTimeout> | undefined;

/** Highlight `text` in message `id` when a jump next lands on it (see {@link paintArmedExcerpt}). */
export function armExcerptHighlight(id: string, text: string | undefined): void {
  armed = text ? { id, text, until: Date.now() + ARM_MS } : undefined;
}

function disarmExcerptHighlight(): void {
  armed = undefined;
  if (clearTimer) clearTimeout(clearTimer);
  if (typeof CSS !== "undefined" && "highlights" in CSS) CSS.highlights.delete(HIGHLIGHT_NAME);
}

/** The range of `excerpt` in `root`'s text, compared without whitespace (blocks select with newlines). */
export function excerptRange(root: Element, excerpt: string): Range | undefined {
  const needle = excerpt.replace(/\s+/g, "");
  if (!needle) return undefined;
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = "";
  const at: { node: Text; offset: number }[] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const data = node.data;
    for (let i = 0; i < data.length; i++) {
      if (/\s/.test(data[i])) continue;
      text += data[i];
      at.push({ node, offset: i });
    }
  }
  const start = text.indexOf(needle);
  if (start < 0) return undefined;
  const first = at[start];
  const last = at[start + needle.length - 1];
  const range = root.ownerDocument.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}

/** Called as a jump flashes `row`: paints the armed excerpt there for `ms`. */
export function paintArmedExcerpt(row: HTMLElement, ms: number): void {
  if (!armed || armed.until < Date.now() || row.getAttribute("data-event-id") !== armed.id) return;
  const { text } = armed;
  armed = undefined;
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return;
  const body = row.querySelector(`[${QUOTABLE_ATTR}]`);
  const range = body && excerptRange(body, text);
  if (!range) return;
  CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(range));
  if (clearTimer) clearTimeout(clearTimer);
  clearTimer = setTimeout(() => CSS.highlights.delete(HIGHLIGHT_NAME), ms);
}
