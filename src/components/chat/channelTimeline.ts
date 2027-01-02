import type { ChatMsg } from "@/components/chat/transport";
import type { ReadableTimelineEntry } from "@/hooks/useNewMessagesDivider";
import type { GitTimelineActivity } from "@/lib/gitActivity";

/** A non-chat item that may appear alongside encrypted channel messages. */
export type GitChannelTimelineEntry =
  | { type: "git-ticket-opened"; id: string; createdAt: number; activity: Extract<GitTimelineActivity, { type: "ticket-opened" }> }
  | { type: "git-comment"; id: string; createdAt: number; activity: Extract<GitTimelineActivity, { type: "comment" }> }
  | { type: "git-status"; id: string; createdAt: number; activity: Extract<GitTimelineActivity, { type: "status-change" }> }
  | { type: "git-ci-run"; id: string; createdAt: number; activity: Extract<GitTimelineActivity, { type: "ci-run" }> };

/** A DM disappearing-messages timer change: a centered notice, not a message. */
export interface DmTimerTimelineEntry {
  type: "dm-timer";
  id: string;
  createdAt: number;
  author: string;
  /** In seconds; 0 means off. */
  seconds: number;
}

/** Posts by banned members a channel no longer shows, in place of the gap they leave. */
export interface BannedHiddenTimelineEntry {
  type: "banned-hidden";
  id: string;
  createdAt: number;
  count: number;
  /** Distinct banned authors among them. */
  authors: number;
}

/** Members who joined a Concord Community (from its Guestbook), oldest first. */
export interface MemberJoinedTimelineEntry {
  type: "member-joined";
  id: string;
  createdAt: number;
  members: string[];
}

/** People joining, leaving or changing role in a NIP-29 group, oldest first. */
export interface MembershipTimelineEntry {
  type: "membership";
  id: string;
  createdAt: number;
  action: "joined" | "left" | "removed" | "role";
  members: string[];
  /** For `role`: what they became, as the relay names it. */
  role?: string;
}

/**
 * Broader than `ChatTransport`: Git events keep their own Nostr identity, and a
 * DM timer change is conversation state rather than a message.
 */
export type ChannelTimelineEntry =
  | { type: "chat"; id: string; createdAt: number; message: ChatMsg }
  | GitChannelTimelineEntry
  | DmTimerTimelineEntry
  | BannedHiddenTimelineEntry
  | MemberJoinedTimelineEntry
  | MembershipTimelineEntry;

export function isGitTimelineEntry(entry: ChannelTimelineEntry): entry is GitChannelTimelineEntry {
  return entry.type !== "chat" && entry.type !== "dm-timer" && entry.type !== "banned-hidden" && entry.type !== "member-joined" && entry.type !== "membership";
}

export function gitActivityEntry(activity: GitTimelineActivity): GitChannelTimelineEntry {
  if (activity.type === "ticket-opened") return { type: "git-ticket-opened", id: `git:${activity.ticket.id}`, createdAt: activity.createdAt, activity };
  if (activity.type === "comment") return { type: "git-comment", id: `git:${activity.comment.id}`, createdAt: activity.createdAt, activity };
  if (activity.type === "ci-run") return { type: "git-ci-run", id: `git:${activity.run.id}`, createdAt: activity.createdAt, activity };
  return { type: "git-status", id: `git:${activity.status.event.id}`, createdAt: activity.createdAt, activity };
}

/**
 * The pubkey a row is attributed to, for muting. `undefined` only for a row
 * attributable to nobody.
 */
export function timelineEntryAuthor(entry: ChannelTimelineEntry): string | undefined {
  switch (entry.type) {
    case "chat":
      return entry.message.pubkey;
    case "dm-timer":
      return entry.author;
    case "banned-hidden":
      // Deliberately unattributed: the placeholder names nobody.
      return undefined;
    case "member-joined":
    case "membership":
      // A folded run names several members; muting one doesn't hide the others.
      return entry.members.length === 1 ? entry.members[0] : undefined;
    case "git-ticket-opened":
      return entry.activity.ticket.author;
    case "git-comment":
      return entry.activity.comment.author;
    case "git-status":
      return entry.activity.status.author;
    case "git-ci-run":
      // The coordinator, not a participant, but mutable all the same.
      return entry.activity.run.author;
  }
}

/**
 * Slots `others` into the already-ordered `ordered` list by time, never
 * reordering `ordered` itself: its order is finer than `at` can say (sub-second
 * `ms`, a reply lifted after its parent). An ordered item stands at the latest
 * time seen so far and wins a tie; `others` tie-break by `tie`.
 */
export function mergeIntoOrdered<A, B>(
  ordered: readonly A[],
  others: readonly B[],
  atA: (a: A) => number,
  atB: (b: B) => number,
  tie: (x: B, y: B) => number,
): (A | B)[] {
  const rest = [...others].sort((x, y) => atB(x) - atB(y) || tie(x, y));
  const out: (A | B)[] = [];
  let j = 0;
  let floor = -Infinity;
  for (const item of ordered) {
    floor = Math.max(floor, atA(item));
    while (j < rest.length && atB(rest[j]) < floor) out.push(rest[j++]);
    out.push(item);
  }
  while (j < rest.length) out.push(rest[j++]);
  return out;
}

/**
 * One entry per message object, so every merge of a timeline shares them: a merge
 * runs on each change, and one still held by a superseded render would otherwise
 * keep a full copy of the timeline's entries.
 */
const chatEntries = new WeakMap<ChatMsg, ChannelTimelineEntry>();

function chatEntry(message: ChatMsg): ChannelTimelineEntry {
  let entry = chatEntries.get(message);
  if (!entry) chatEntries.set(message, (entry = { type: "chat", id: `chat:${message.id}`, createdAt: message.created_at, message }));
  return entry;
}

/**
 * Oldest-first merge. `chat` is taken in the order given (the source's fold
 * already ordered it); Git and `extra` entries (e.g. Concord timer notices)
 * slot in by time, with IDs breaking their ties.
 */
export function mergeChannelTimeline(chat: readonly ChatMsg[], git: readonly GitTimelineActivity[], extra: readonly ChannelTimelineEntry[] = []): ChannelTimelineEntry[] {
  const chatEntries: ChannelTimelineEntry[] = chat.map(chatEntry);
  const entries = mergeIntoOrdered(
    chatEntries,
    [...git.map(gitActivityEntry), ...extra],
    (e) => e.createdAt,
    (e) => e.createdAt,
    (a, b) => a.id.localeCompare(b.id),
  );
  const seen = new Set<string>();
  return entries
    .filter((entry) => {
      if (seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    });
}

/**
 * The entries the "NEW" divider may sit on, named as MessageTimeline names its rows: a chat
 * row by its message id, anything else by its entry id. Placeholders for hidden posts and
 * membership notices are nothing new to read.
 */
export function unreadCandidates(entries: readonly ChannelTimelineEntry[]): ReadableTimelineEntry[] {
  return entries.flatMap((entry) => entry.type === "banned-hidden" || entry.type === "member-joined" || entry.type === "membership" ? [] : [{
    id: entry.type === "chat" ? entry.message.id : entry.id,
    createdAt: entry.createdAt,
    author: entry.type === "chat" ? entry.message.pubkey : entry.type === "dm-timer" ? entry.author : entry.type === "git-ticket-opened" ? entry.activity.ticket.author : entry.type === "git-comment" ? entry.activity.comment.author : entry.type === "git-ci-run" ? entry.activity.run.author : entry.activity.status.author,
  }]);
}

/**
 * Whether an entry folds into its predecessor's row. Only adjacent entries
 * group (chat breaks the run): one author's tickets in one repo, comments on
 * one ticket, status changes on one ticket, and CI runs ACROSS workflows (a
 * push fires them all; the per-workflow fold is `groupCIRunsByWorkflow`).
 */
export function isGitContinuation(previous: ChannelTimelineEntry | undefined, entry: ChannelTimelineEntry | undefined): boolean {
  if (!previous || !entry) return false;
  if (previous.type === "git-ticket-opened" && entry.type === "git-ticket-opened") {
    // Type and repo too, so the group's one sentence holds for every ticket.
    return previous.activity.ticket.author === entry.activity.ticket.author
      && previous.activity.ticket.type === entry.activity.ticket.type
      && previous.activity.repository.coordinate === entry.activity.repository.coordinate;
  }
  if (previous.type === "git-comment" && entry.type === "git-comment") {
    return previous.activity.ticket.id === entry.activity.ticket.id;
  }
  if (previous.type === "git-status" && entry.type === "git-status") {
    return previous.activity.ticket.id === entry.activity.ticket.id;
  }
  return previous.type === "git-ci-run" && entry.type === "git-ci-run";
}
