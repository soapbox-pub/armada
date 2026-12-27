/**
 * Titled posts and the forum feed — CORD-03 §3. A forum post is a kind-9 message
 * with a `["subject", <title>]` tag (NIP-14); its kind-1111 replies are the
 * comments. Clients without forum support render a normal message with a thread.
 * The tag marks the MESSAGE; the channel `view` (`channelView.ts`) only picks the
 * default presentation. Pure: the feed rearranges the same folded output.
 */

import type { ForumTag, PostView } from "@/concord/lib/forumState";
import { isImageAttachment, pinAttachmentEntries } from "@/concord/lib/pinAttachments";
import { isTitledPost, SUBJECT_MAX_BYTES, SUBJECT_TAG, subjectOf, truncateUtf8, utf8Len } from "@/concord/lib/postTitle";
import { threadSummary, type ChatMsg } from "@/components/chat/transport";

import type { EncryptedRef } from "@/hooks/useResolvedMediaSrc";
import { t } from "@/i18n/intl";

export { isTitledPost, SUBJECT_MAX_BYTES, SUBJECT_TAG, subjectOf, truncateUtf8 };

/**
 * Tags for a new post's kind-9 rumor. Throws rather than publishing a clipped
 * title (the composer enforces the same limit).
 */
export function subjectTags(title: string): string[][] {
  const trimmed = title.replace(/\s+/g, " ").trim();
  if (!trimmed) throw new Error(t({ id: "concordForum.titleRequired", defaultMessage: "A post needs a title." }));
  if (utf8Len(trimmed) > SUBJECT_MAX_BYTES) {
    throw new Error(
      t({ id: "concordForum.titleTooLong", defaultMessage: "Titles are limited to {max} bytes." }, { max: SUBJECT_MAX_BYTES }),
    );
  }
  return [[SUBJECT_TAG, trimmed]];
}

/** Bytes of a draft title, for the composer's remaining-budget hint. */
export function subjectBytes(title: string): number {
  return utf8Len(title.replace(/\s+/g, " ").trim());
}

/** A feed row's preview image. */
export type ForumImage = EncryptedRef & { spoiler?: boolean };

/**
 * A post's images, in order, for the feed gallery — using the pin extractor's
 * rules (sanitized URLs, no local-network hosts or SVG), since rows render
 * unprompted. Spoilers are kept, to be covered.
 */
export function forumImages(root: { content: string; tags: string[][] }): ForumImage[] {
  return pinAttachmentEntries(root.content, root.tags)
    .filter(isImageAttachment)
    .map((e) => ({
      url: e.url,
      encryption: e.encryption,
      mime: e.mime,
      dim: e.dim,
      blurhash: e.blurhash,
      fallbacks: e.fallbacks,
      spoiler: e.spoiler,
    }));
}

/** The longest a card's words run before its lines clamp them. */
const EXCERPT_MAX = 400;

/** A post's words for a gallery card: no links or markup, and what a spoiler hides kept hidden. */
export function postExcerpt(content: string): string {
  return content
    // Before the cut, which could otherwise part a spoiler from its end.
    .replace(/\|\|[\s\S]+?\|\|/g, "▒▒▒")
    .slice(0, EXCERPT_MAX * 4)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(?:https?:\/\/|nostr:)\S+/g, "")
    .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, "")
    .replace(/\*\*|__|~~|`+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, EXCERPT_MAX);
}

/** One post as the feed lists it, derived from the timeline and its threads. */
export interface ForumPost {
  root: ChatMsg;
  title: string;
  replyCount: number;
  /** Newest activity in the post — the newest comment, or the post itself. Unix SECONDS. */
  lastActivityAt: number;
  /** Who produced that newest activity (never lights "new" for the reader's own words). */
  lastActivityBy: string;
  /** Distinct commenters, newest-first, for an avatar stack. */
  participants: string[];
  pinned: boolean;
  /** Its Forum's tags. */
  tags: readonly ForumTag[];
  /** Closed to comments, by a manager or by going quiet. */
  locked: boolean;
}

const NO_TAGS: readonly ForumTag[] = [];

export type ForumSort = "active" | "newest";
export type ForumLayout = "list" | "gallery";

/**
 * The feed: titled posts in the loaded window, pinned first, then by `sort`
 * (`active` = latest comment, `newest` = post time); ties on lower id.
 */
export function forumPosts(
  topLevel: readonly ChatMsg[],
  repliesFor: (rootId: string) => readonly ChatMsg[],
  opts: {
    sort: ForumSort;
    isPinned?: (id: string) => boolean;
    /** Reads a root's title; the CORD-03 subject unless another protocol's threads are listed. */
    titleOf?: (root: ChatMsg) => string | undefined;
    /** The post with its states folded in, where the transport folds them. */
    viewOf?: (id: string) => PostView | undefined;
  },
): ForumPost[] {
  const out: ForumPost[] = [];
  for (const root of topLevel) {
    const title = (opts.titleOf ?? subjectOf)(root);
    if (!title) continue;
    const replies = repliesFor(root.id);
    const view = opts.viewOf?.(root.id);
    // Newest activity is found by scanning, not read off the last slot, so an
    // ordering violation only affects avatar order.
    const { participants } = threadSummary(replies as ChatMsg[]);
    let newest: ChatMsg = root;
    for (const r of replies) if (r.created_at > newest.created_at) newest = r;
    out.push({
      root,
      title,
      replyCount: replies.length,
      lastActivityAt: newest.created_at,
      lastActivityBy: newest.pubkey,
      participants,
      pinned: Boolean(opts.isPinned?.(root.id)),
      tags: view?.tags ?? NO_TAGS,
      locked: view?.locked ?? false,
    });
  }
  const keyOf = opts.sort === "active" ? (p: ForumPost) => p.lastActivityAt : (p: ForumPost) => p.root.created_at;
  out.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const d = keyOf(b) - keyOf(a);
    if (d !== 0) return d;
    return a.root.id < b.root.id ? -1 : a.root.id > b.root.id ? 1 : 0;
  });
  return out;
}
