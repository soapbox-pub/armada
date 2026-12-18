import { nip19 } from "nostr-tools";
import { getEventHash, verifyEvent } from "nostr-tools/pure";

import { eventNaddr } from "@/lib/naddrLink";
import { isNostrId } from "@/lib/nostrId";
import { KIND_DM_CHAT } from "@/lib/nip17/protocol";
import { buildThemeDefinitionEvent, THEME_DEFINITION_KIND } from "@/lib/themeEvent";

import type { AddrCoords } from "@/hooks/useEvent";
import type { NostrRumor } from "@/lib/nostrRumor";
import type { ThemeConfig } from "@/themes";
import type { NostrEvent } from "@nostrify/nostrify";

/**
 * A theme (kind 36767) or sticker pack (NIP-30 kind 30030) sent privately:
 * the whole event rides INSIDE a NIP-17 kind-14 rumor, so it is gift-wrapped
 * to its recipients and never reaches a relay in the clear. The message text
 * is the item's `nostr:naddr`, which other clients show as a link; Armada
 * renders the carried copy in its place without fetching anything.
 */

/** `["embed", <event JSON>]` on the kind-14 rumor. */
export const PRIVATE_ITEM_TAG = "embed";

const KIND_EMOJI_SET = 30030;

/** The kinds that can be sent this way. */
export const PRIVATE_ITEM_KINDS: readonly number[] = [THEME_DEFINITION_KIND, KIND_EMOJI_SET];

/**
 * Ceiling on the carried event. The rumor is NIP-44 encrypted into the seal and
 * the seal again into the wrap, each inflating it by a third, under NIP-44's
 * 64 KiB plaintext limit.
 */
export const MAX_PRIVATE_ITEM_BYTES = 30_000;

/** The event as carried: unsigned unless it carries someone else's signature. */
function carriedJson(item: NostrRumor): string {
  const { id, pubkey, created_at, kind, tags, content } = item;
  const sig = (item as Partial<NostrEvent>).sig;
  return JSON.stringify({ id, pubkey, created_at, kind, tags, content, ...(sig ? { sig } : {}) });
}

/** Whether `item` fits a private send (see {@link MAX_PRIVATE_ITEM_BYTES}). */
export function privateItemFits(item: NostrRumor): boolean {
  return new TextEncoder().encode(carriedJson(item)).length <= MAX_PRIVATE_ITEM_BYTES;
}

/** The kind-14 content and extra tags that carry `item`. */
export function privateItemMessage(item: NostrRumor): { content: string; tags: string[][] } {
  const naddr = eventNaddr(item);
  if (!naddr || !PRIVATE_ITEM_KINDS.includes(item.kind)) throw new Error("Not a shareable item");
  return { content: `nostr:${naddr}`, tags: [[PRIVATE_ITEM_TAG, carriedJson(item)]] };
}

function isTagList(value: unknown): value is string[][] {
  return Array.isArray(value)
    && value.every((tag) => Array.isArray(tag) && tag.every((v) => typeof v === "string"));
}

/**
 * The items carried on a message by `author`. A copy is accepted when its
 * author is the message's (whose seal already proved who sent it), or when it
 * holds a valid signature of its own; anything else is dropped. Only kind-14
 * rumors carry them, as only those are sealed.
 */
export function parsePrivateItems(message: { kind: number; pubkey: string; tags: string[][] }): NostrRumor[] {
  if (message.kind !== KIND_DM_CHAT) return [];
  const out: NostrRumor[] = [];
  for (const tag of message.tags) {
    if (tag[0] !== PRIVATE_ITEM_TAG || !tag[1] || tag[1].length > MAX_PRIVATE_ITEM_BYTES * 2) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(tag[1]);
    } catch {
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.kind !== "number" || !PRIVATE_ITEM_KINDS.includes(r.kind)) continue;
    if (!isNostrId(r.pubkey) || typeof r.created_at !== "number" || typeof r.content !== "string") continue;
    if (!isTagList(r.tags) || !r.tags.some(([n]) => n === "d")) continue;
    const unsigned = { kind: r.kind, pubkey: r.pubkey, created_at: r.created_at, tags: r.tags, content: r.content };
    const id = getEventHash(unsigned);
    if (r.pubkey !== message.pubkey) {
      if (typeof r.sig !== "string" || r.id !== id) continue;
      if (!verifyEvent({ ...unsigned, id, sig: r.sig })) continue;
    }
    out.push({ ...unsigned, id });
  }
  return out;
}

/** The carried item at an naddr's coordinate, if any. */
export function findPrivateItem(items: readonly NostrRumor[], addr: AddrCoords): NostrRumor | undefined {
  return items.find((item) =>
    item.kind === addr.kind
    && item.pubkey === addr.pubkey
    && (item.tags.find(([n]) => n === "d")?.[1] ?? "") === addr.identifier);
}

/** A theme the sender never published, as the kind-36767 event it would have been. */
export function privateThemeItem(theme: ThemeConfig, pubkey: string, createdAt: number): NostrRumor {
  const template = buildThemeDefinitionEvent(theme.title ?? "", theme.colors, undefined, {
    font: theme.font,
    titleFont: theme.titleFont,
    background: theme.background,
    source: theme.source,
  });
  const unsigned = { ...template, pubkey, created_at: createdAt };
  return { ...unsigned, id: getEventHash(unsigned) };
}

/**
 * The `embed` tags among `tags` whose item `content` still links to as a
 * `nostr:naddr`, one per item: a composer carries only what its text names.
 */
export function referencedEmbedTags(tags: readonly string[][], content: string): string[][] {
  const named = new Set<string>();
  for (const [, bech] of content.matchAll(/nostr:(naddr1[02-9ac-hj-np-z]+)/gi)) {
    try {
      const decoded = nip19.decode(bech.toLowerCase());
      if (decoded.type === "naddr") named.add(`${decoded.data.kind}:${decoded.data.pubkey}:${decoded.data.identifier}`);
    } catch { /* not an naddr */ }
  }
  const out: string[][] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    if (tag[0] !== PRIVATE_ITEM_TAG || !tag[1]) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(tag[1]);
    } catch {
      continue;
    }
    const r = raw as { kind?: unknown; pubkey?: unknown; tags?: unknown } | null;
    if (!r || !isTagList(r.tags)) continue;
    const key = `${String(r.kind)}:${String(r.pubkey)}:${r.tags.find(([n]) => n === "d")?.[1] ?? ""}`;
    if (!named.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push([...tag]);
  }
  return out;
}
