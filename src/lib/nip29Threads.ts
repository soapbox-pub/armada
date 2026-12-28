/**
 * NIP-29 threads come in two shapes, and a reply takes its root's:
 *
 * - Under a chat message, Buzz's convention (NIP-CW, which Amethyst also reads):
 *   a kind 9 with a NIP-10 MARKED `reply` `e` tag, so every NIP-29 client still
 *   receives it as chat. One flagged `["broadcast","1"]` also stays on the
 *   timeline. Kind-1111 comments here, which Armada sent before, are only read.
 * - Under a NIP-7D thread (a titled kind 11), NIP-22 kind-1111 comments, which
 *   is what Flotilla and Nostrord send and the only replies they look for.
 */

import { nip19 } from "nostr-tools";

import { buzzThreadRef, isBroadcastReply } from "@/buzz/protocol";
import { KIND_COMMENT, KIND_GROUP_CHAT, KIND_THREAD } from "@/lib/nip29";
import { inlineReplyQuoteId, leadingReplyPointer } from "@/lib/quoteReply";

interface TaggedEvent {
  kind: number;
  tags: string[][];
}

/** The thread root an event replies into, or undefined for a timeline message. */
export function nip29ThreadRootOf(event: TaggedEvent): string | undefined {
  if (event.kind === KIND_COMMENT) return event.tags.find(([n, v]) => n === "E" && v)?.[1];
  if (event.kind !== KIND_GROUP_CHAT) return undefined;
  return buzzThreadRef(event.tags).rootId || undefined;
}

/** The thread an event belongs to: the one it replies in, or the one it starts. */
export function nip29ThreadIdOf(event: TaggedEvent & { id: string }): string | undefined {
  return nip29ThreadRootOf(event) ?? (event.kind === KIND_THREAD ? event.id : undefined);
}

/** The newest message (unix s) a room's notification shows per thread id, "" being its chat. */
export type ThreadTimes = Record<string, number>;

/** Note one more message, keeping the newest per thread. */
export function withThreadTime(times: ThreadTimes | undefined, thread: string | undefined, at: number): ThreadTimes {
  const key = thread ?? "";
  return { ...times, [key]: Math.max(times?.[key] ?? 0, at) };
}

/** Whether an event lives only in its thread, never as a timeline row. */
export function isNip29ThreadOnly(event: TaggedEvent): boolean {
  if (event.kind === KIND_COMMENT) return true;
  return nip29ThreadRootOf(event) !== undefined && !isBroadcastReply(event.tags);
}

/** Longest title shown for a thread; one cut from its first line is not a paragraph. */
const TITLE_MAX = 200;

function oneLine(text: string | undefined): string {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}\u2026` : line;
}

/**
 * A kind-11 thread's title, or undefined for any other kind. NIP-7D's `title`,
 * else the `subject` older Nostrord threads carry, else the first line.
 */
export function nip29ThreadTitle(event: { kind: number; content: string; tags: string[][] }): string | undefined {
  if (event.kind !== KIND_THREAD) return undefined;
  const tag = (name: string) => oneLine(event.tags.find(([n, v]) => n === name && v?.trim())?.[1]);
  return tag("title") || tag("subject") || oneLine(event.content.trim().split("\n")[0]) || undefined;
}

/** What a search over a group's messages matches: a thread's title is part of its text. */
export function nip29SearchText(event: { kind: number; content: string; tags: string[][] }): string {
  const title = nip29ThreadTitle(event);
  const body = nip29Body(event);
  return title && !body.trim().startsWith(title) ? `${title}\n${body}` : body;
}

/** What a notification says for an event: a thread is announced by its title. */
export function nip29NotificationText(event: { kind: number; content: string; tags: string[][] }): string {
  return nip29ThreadTitle(event) ?? nip29Body(event);
}

/** A message's or comment's own text: without the pointer to its parent that a Flotilla reply opens with. */
export function nip29Body(event: { kind: number; content: string; tags: string[][] }): string {
  const replies = event.kind === KIND_GROUP_CHAT || event.kind === KIND_COMMENT;
  return (replies ? leadingReplyPointer(event)?.body : undefined) ?? event.content;
}

/**
 * Whether an event is addressed to `pubkey`: by a `p` tag, or as a comment straight on
 * their thread. Nostrord names the thread's author there in `P` alone.
 */
export function nip29AddressedTo(event: { kind: number; content: string; tags: string[][] }, pubkey: string): boolean {
  if (event.tags.some(([n, v]) => n === "p" && v === pubkey)) return true;
  return event.kind === KIND_COMMENT
    && !nip29CommentParentOf(event)
    && event.tags.some(([n, v]) => n === "P" && v === pubkey);
}

/** Whether an event is a comment on a NIP-7D thread started in no group. */
export function isGeneralComment(event: TaggedEvent): boolean {
  return event.kind === KIND_COMMENT
    && !event.tags.some(([n, v]) => n === "h" && v)
    && event.tags.some(([n, v]) => n === "K" && v === String(KIND_THREAD))
    && nip29ThreadRootOf(event) !== undefined;
}

/** Tags for a new NIP-7D thread; an empty `groupId` starts it in no group (Flotilla's "General"). */
export function buildNip29ThreadTags(title: string, groupId: string): string[][] {
  return [...(groupId ? [["h", groupId]] : []), ["title", title.replace(/\s+/g, " ").trim()]];
}

/**
 * Tags for a comment on a kind-11 thread. NIP-7D has every reply name the thread as its
 * parent, so one answering `parent`, a comment in it, points there with a `q` and its
 * author's `p`, beside the pointer {@link withNip29CommentPointer} opens the text with.
 * An empty `groupId` is a thread in no group. `drop` names tags of the thread's own to
 * leave out, for a relay that refuses an event for its number of indexable tags.
 */
export function buildNip29CommentTags(
  root: { id: string; kind: number; pubkey: string },
  groupId: string,
  relayUrl: string,
  { drop = "", parent }: { drop?: string; parent?: { id: string; pubkey: string } } = {},
): string[][] {
  const tags = [
    ["h", groupId],
    ["E", root.id, relayUrl, root.pubkey],
    ["K", String(root.kind)],
    ["P", root.pubkey],
    ["e", root.id, relayUrl, root.pubkey],
    ["k", String(root.kind)],
    ["p", root.pubkey],
  ].filter(([name, value]) => value && !drop.includes(name));
  if (parent && parent.id !== root.id) {
    tags.push(["q", parent.id, relayUrl, parent.pubkey]);
    if (!tags.some(([n, v]) => n === "p" && v === parent.pubkey)) tags.push(["p", parent.pubkey]);
  }
  return tags;
}

/** A comment's text, opening with a pointer to the comment it answers: what Flotilla draws the quote from. */
export function withNip29CommentPointer(
  content: string,
  root: { id: string },
  parent: { id: string; pubkey: string } | undefined,
  relayUrl: string,
): string {
  if (!parent || parent.id === root.id) return content;
  return `nostr:${nip19.neventEncode({ id: parent.id, author: parent.pubkey, relays: [relayUrl] })}\n\n${content}`;
}

/**
 * The comment a reply in a NIP-7D thread answers, when that isn't the thread itself: the
 * parent Nostrord tags, or the one pointed at from the text, as Flotilla and Armada do.
 */
export function nip29CommentParentOf(event: { kind: number; content: string; tags: string[][] }): string | undefined {
  if (event.kind !== KIND_COMMENT) return undefined;
  const root = nip29ThreadRootOf(event);
  const parent = event.tags.find(([n, v]) => n === "e" && v)?.[1];
  if (parent && parent !== root) return parent;
  // The `q` alone once an edit here has dropped the pointer from the text.
  const pointed = leadingReplyPointer(event)?.parentId ?? inlineReplyQuoteId(event);
  return pointed !== root ? pointed : undefined;
}

/** How long after a thread its own chat announcement can come. */
const ANNOUNCE_WINDOW_SECS = 5 * 60;

/**
 * Whether a chat message only announces a thread already on the timeline.
 * Nostrord posts one beside a new thread when asked to ("Started a thread: <title>"
 * and its `nevent`) and Flotilla shares the bare `nevent`, so the pair would show the
 * thread twice. Someone else
 * sharing it, or its author doing so later, is a message of its own.
 */
export function isThreadAnnouncement(
  event: { kind: number; pubkey: string; content: string; created_at: number },
  threads: ReadonlyMap<string, { pubkey: string; created_at: number }>,
): boolean {
  if (event.kind !== KIND_GROUP_CHAT || threads.size === 0) return false;
  const ref = /^\s*(?:Started a thread(?:: [^\n]*)?\n)?(?:nostr:)?(nevent1[a-z0-9]+|note1[a-z0-9]+)\s*$/.exec(event.content)?.[1];
  if (!ref) return false;
  let id: string | undefined;
  try {
    const decoded = nip19.decode(ref);
    if (decoded.type === "nevent") id = decoded.data.id;
    else if (decoded.type === "note") id = decoded.data;
  } catch {
    return false;
  }
  const thread = id ? threads.get(id) : undefined;
  return thread !== undefined && thread.pubkey === event.pubkey
    && Math.abs(event.created_at - thread.created_at) <= ANNOUNCE_WINDOW_SECS;
}

/**
 * Tags for a kind-9 thread reply to `root` (Buzz's `buildReplyTags`, with the
 * parent always the root since the panel is flat), plus a NIP-C7 `q` so a
 * client without threads still shows what it answers. A root that is itself a
 * legacy kind-1111 comment hands on its own root.
 */
export function buildNip29ThreadReplyTags(
  root: { id: string; kind: number; pubkey: string; tags: string[][] },
  groupId: string,
  relayUrl: string,
): string[][] {
  const rootId = nip29ThreadRootOf(root) ?? root.id;
  const tags: string[][] = [["h", groupId]];
  if (rootId === root.id) {
    tags.push(["e", root.id, "", "reply"]);
  } else {
    tags.push(["e", rootId, "", "root"]);
    tags.push(["e", root.id, "", "reply"]);
  }
  tags.push(["q", root.id, relayUrl, root.pubkey]);
  tags.push(["p", root.pubkey]);
  return tags;
}
