/**
 * Forum post states and settings, as Vector defines them (its `community/forum.rs`):
 * a kind-3340 rumor `e`-names a titled post and changes its title, tags or lock, each
 * field judged on its own against the Roster as it stands, the newest valid one
 * winning. An auto-lock closes a post gone quiet. Pure, and shared by the fold, the
 * send path and the panes.
 */

import type { FoldedControl } from "@/concord/lib/control";
import { readTitle } from "@/concord/lib/postTitle";
import { channelPermissions, hasPermission, Permissions } from "@/concord/lib/roles";
import type { ChannelMetadata } from "@/concord/lib/types";

/** The most of its Channel's tags a post carries, and a Forum defines. */
export const MAX_POST_TAGS = 5;
export const MAX_FORUM_TAGS = 20;
const MAX_TAG_NAME_BYTES = 32;
const MAX_TAG_EMOJI_BYTES = 64;
/** The longest auto-lock read: a year of quiet. */
const MAX_AUTOLOCK_SECS = 366 * 86_400;

const byteLength = (s: string) => new TextEncoder().encode(s).length;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One tag a Forum offers its posts. */
export interface ForumTag {
  /** 8 lowercase hex, stable across renames. */
  id: string;
  name: string;
  emoji?: string;
  /** Only those who manage threads apply it. */
  moderated: boolean;
}

export interface ForumSettings {
  tags: ForumTag[];
  /** A new post must carry a tag, when the Forum has any. Kept on send, never judged on read. */
  requireTag: boolean;
  /** The order the Forum opens to. */
  sort: "active" | "newest";
  /** How the feed is laid out: rows, or cards led by each post's first picture. */
  layout: "list" | "gallery";
  /** A post quiet this long locks; 0 never. */
  autolockSecs: number;
}

const isTagId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}$/.test(v);

/** Well-formed tag ids, the first of each kept, at most {@link MAX_POST_TAGS}. */
function cleanIds(ids: readonly unknown[]): string[] {
  return [...new Set(ids.filter(isTagId))].slice(0, MAX_POST_TAGS);
}

function readForumTag(v: unknown): ForumTag | undefined {
  if (!isRecord(v) || !isTagId(v.id)) return undefined;
  const { name, emoji, moderated = false } = v;
  if (typeof name !== "string" || !name.trim() || byteLength(name) > MAX_TAG_NAME_BYTES) return undefined;
  if (typeof moderated !== "boolean") return undefined;
  if (emoji === undefined || emoji === null) return { id: v.id, name, moderated };
  if (typeof emoji !== "string" || !emoji || byteLength(emoji) > MAX_TAG_EMOJI_BYTES) return undefined;
  return { id: v.id, name, emoji, moderated };
}

/** A Forum's settings as its metadata carries them: malformed tags dropped, the rest read as unset. */
export function forumSettings(metadata: ChannelMetadata | undefined): ForumSettings {
  const tags = new Map<string, ForumTag>();
  if (Array.isArray(metadata?.forum_tags)) {
    for (const raw of metadata.forum_tags) {
      const tag = readForumTag(raw);
      if (tag && !tags.has(tag.id) && tags.size < MAX_FORUM_TAGS) tags.set(tag.id, tag);
    }
  }
  const secs = metadata?.forum_autolock_secs;
  return {
    tags: [...tags.values()],
    requireTag: metadata?.forum_require_tag === true,
    sort: metadata?.forum_sort === "newest" ? "newest" : "active",
    layout: metadata?.forum_layout === "gallery" ? "gallery" : "list",
    autolockSecs: typeof secs === "number" && Number.isInteger(secs) && secs >= 0 && secs <= MAX_AUTOLOCK_SECS ? secs : 0,
  };
}

/** A blank tag for a Forum's settings, with an id of its own. */
export function newForumTag(): ForumTag {
  const id = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { id, name: "", moderated: false };
}

/** Whether readers would keep this tag. */
export const validForumTag = (tag: ForumTag): boolean => readForumTag(tag) !== undefined;

/** Settings as they are written: names and emoji trimmed, and no blank emoji. */
export function tidyForumSettings(settings: ForumSettings): ForumSettings {
  return {
    ...settings,
    tags: settings.tags.map(({ id, name, emoji, moderated }) => ({ id, name: name.trim(), ...(emoji?.trim() ? { emoji: emoji.trim() } : {}), moderated })),
  };
}

/** Metadata with a Forum's settings, each default left unwritten as Vector leaves it. The rest is untouched. */
export function withForumSettings(metadata: ChannelMetadata, settings: ForumSettings): ChannelMetadata {
  const { tags, requireTag, sort, layout, autolockSecs } = tidyForumSettings(settings);
  const next: ChannelMetadata = { ...metadata };
  const set = (key: string, value: unknown, unset: boolean) => {
    if (unset) delete next[key];
    else next[key] = value;
  };
  set("forum_tags", tags, tags.length === 0);
  set("forum_require_tag", true, !requireTag);
  set("forum_sort", sort, sort === "active");
  set("forum_layout", layout, layout === "list");
  set("forum_autolock_secs", autolockSecs, autolockSecs === 0);
  return next;
}

/** The tag ids a post's rumor carries, as `["t", id]`. */
export function postTagIds(tags: readonly string[][]): string[] {
  return cleanIds(tags.filter((t) => t[0] === "t").map((t) => t[1]));
}

/** What one post state changes; an absent field leaves it as it was. */
export interface PostStateChange {
  title?: string;
  tags?: string[];
  locked?: boolean;
}

/** A state's content, each field of the wrong shape dropped; undefined when nothing in it is usable. */
export function parsePostState(content: string): PostStateChange | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!isRecord(raw)) return undefined;
  const title = readTitle(raw.title);
  const change: PostStateChange = {
    ...(title !== undefined ? { title } : {}),
    ...(Array.isArray(raw.tags) ? { tags: cleanIds(raw.tags) } : {}),
    ...(typeof raw.locked === "boolean" ? { locked: raw.locked } : {}),
  };
  return Object.keys(change).length > 0 ? change : undefined;
}

/** Whether a member manages a Channel's posts: the owner, a holder of Manage Channels, or of Manage Threads there. */
export function managesThreads(control: FoldedControl, member: string, channelIdHex: string): boolean {
  if (member === control.ownerHex) return true;
  if (control.banned.has(member)) return false;
  if (hasPermission(control.roster, member, Permissions.MANAGE_CHANNELS)) return true;
  const isPrivate = control.channels.get(channelIdHex)?.isPrivate ?? false;
  return (channelPermissions(control.roster, control.ownerHex, member, channelIdHex, isPrivate) & Permissions.MANAGE_THREADS) !== 0n;
}

/** Whether a member may comment in a Channel: Send Messages in Threads there, or managing its posts. Everyone on a legacy Roster. */
export function mayCommentIn(control: FoldedControl, member: string, channelIdHex: string): boolean {
  if (control.roster.everyone === undefined) return true;
  const isPrivate = control.channels.get(channelIdHex)?.isPrivate ?? false;
  return (channelPermissions(control.roster, control.ownerHex, member, channelIdHex, isPrivate) & Permissions.SEND_IN_THREADS) !== 0n
    || managesThreads(control, member, channelIdHex);
}

/** What a Channel's posts are judged by. */
export interface ForumRules {
  settings: ForumSettings;
  manages: (author: string) => boolean;
  mayComment: (author: string) => boolean;
}

/** A Channel's {@link ForumRules} by the Roster as it stands; undefined until its Channel is known. */
export function forumRulesOf(control: FoldedControl | undefined, channelIdHex: string | null): ForumRules | undefined {
  const channel = channelIdHex ? control?.channels.get(channelIdHex) : undefined;
  if (!control || !channel || !channelIdHex) return undefined;
  const remember = (judge: (author: string) => boolean) => {
    const verdicts = new Map<string, boolean>();
    return (author: string) => {
      let verdict = verdicts.get(author);
      if (verdict === undefined) verdicts.set(author, (verdict = judge(author)));
      return verdict;
    };
  };
  return {
    settings: forumSettings(channel.metadata),
    manages: remember((pk) => managesThreads(control, pk, channelIdHex)),
    mayComment: remember((pk) => mayCommentIn(control, pk, channelIdHex)),
  };
}

/** One post state, opened. */
export interface PostState {
  id: string;
  author: string;
  ms: number;
  change: PostStateChange;
}

/** A comment as its post is judged with it. */
export interface CommentFact {
  id: string;
  author: string;
  ms: number;
  /** A writer address carried it: its writer key vouched for it (CORD-03 §1). */
  writer: boolean;
}

/** A post as its readers see it, every state folded in. */
export interface PostView {
  title: string;
  /** Its Forum's tags, in the post's order. */
  tags: ForumTag[];
  locked: boolean;
  /** Who locked it; absent when it locked by going quiet. */
  lockedBy?: string;
  /** The comments its readers don't see: dated after a lock, or by someone who can't comment. */
  hidden: ReadonlySet<string>;
}

/**
 * `ids` as `by` may apply them: the Forum's own tags only, a moderated one only from a
 * manager. `keep` holds the tags already there, whose moderated ones a member can't take off.
 */
function applicable(rules: ForumRules, by: string, ids: readonly string[], keep: readonly string[]): string[] {
  const moderated = new Map(rules.settings.tags.map((t) => [t.id, t.moderated]));
  const known = ids.filter((id) => moderated.has(id));
  if (rules.manages(by)) return known.slice(0, MAX_POST_TAGS);
  const kept = keep.filter((id) => moderated.get(id));
  return [...new Set([...kept, ...known.filter((id) => !moderated.get(id))])].slice(0, MAX_POST_TAGS);
}

/** Something that opens, closes or keeps alive a post's comments. */
type PostMoment =
  | { ms: number; id: string; lock: boolean; by: string }
  | { ms: number; id: string; comment: CommentFact };

const compareIds = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Oldest first. Within a millisecond: comments by id, then locks with the lower id last, so it stands. */
function inOrder(a: PostMoment, b: PostMoment): number {
  if (a.ms !== b.ms) return a.ms - b.ms;
  if ("comment" in a) return "comment" in b ? compareIds(a, b) : -1;
  return "comment" in b ? 1 : compareIds(b, a);
}

/**
 * What readers see of a post at `nowMs`. Clients must agree on all of it:
 * - its author and managers set its title and tags, managers alone its lock, and the
 *   newest word on each stands (of two in one millisecond, the lower id's);
 * - a poll's title is its question, so it never changes;
 * - while it is locked, only managers' comments show;
 * - with an auto-lock it closes once that long passes without a shown comment or an unlock.
 */
export function foldPost(
  rules: ForumRules,
  post: { author: string; ms: number; title: string; tags: readonly string[]; poll: boolean },
  states: readonly PostState[],
  comments: readonly CommentFact[],
  nowMs: number,
): PostView {
  const quietMs = rules.settings.autolockSecs > 0 ? rules.settings.autolockSecs * 1000 : Infinity;
  const newestFirst = [...states].sort((a, b) => b.ms - a.ms || compareIds(a, b));
  const edits = newestFirst.filter((s) => s.author === post.author || rules.manages(s.author));

  const retitle = post.poll ? undefined : edits.find((s) => s.change.title !== undefined);
  // Each retag builds on the one before: a member's keeps the moderated tags it finds.
  const tagIds = edits.reduceRight<string[]>(
    (found, { author, change }) => (change.tags ? applicable(rules, author, change.tags, found) : found),
    applicable(rules, post.author, post.tags, []),
  );

  const moments: PostMoment[] = comments.map((comment) => ({ ms: comment.ms, id: comment.id, comment }));
  for (const { id, ms, author, change } of states) {
    if (change.locked !== undefined && rules.manages(author)) moments.push({ ms, id, lock: change.locked, by: author });
  }
  const hidden = new Set<string>();
  let lockedBy: string | undefined;
  let closesAt = post.ms + quietMs;
  for (const moment of moments.sort(inOrder)) {
    if ("comment" in moment) {
      const { id, author, writer } = moment.comment;
      const open = lockedBy === undefined && moment.ms <= closesAt;
      const shown = rules.manages(author) || (open && (writer || rules.mayComment(author)));
      if (!shown) {
        hidden.add(id);
        continue;
      }
    } else {
      lockedBy = moment.lock ? moment.by : undefined;
      if (moment.lock) continue;
    }
    closesAt = Math.max(closesAt, moment.ms + quietMs);
  }

  const offered = new Map(rules.settings.tags.map((tag) => [tag.id, tag]));
  return {
    title: retitle?.change.title ?? post.title,
    tags: tagIds.flatMap((id) => offered.get(id) ?? []),
    locked: lockedBy !== undefined || nowMs > closesAt,
    ...(lockedBy !== undefined ? { lockedBy } : {}),
    hidden,
  };
}
