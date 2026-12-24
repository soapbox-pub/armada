/**
 * What a NIP-29 relay says about its channels beyond their names: how they nest
 * (`parent`/`child`), what each accepts (`supported_kinds`), who is asking to join
 * and who came and went. Pure; the hooks read the events.
 */

import {
  KIND_GROUP_METADATA,
  KIND_JOIN_REQUEST,
  KIND_LEAVE_REQUEST,
  KIND_PUT_USER,
  KIND_REMOVE_USER,
  type Nip29Group,
} from "@/lib/nip29";

import type { ChannelTimelineEntry, MembershipTimelineEntry } from "@/components/chat/channelTimeline";
import type { NostrRumor } from "@/lib/nostrRumor";

/** Whether the group takes `kind`; one that lists no `supported_kinds` takes all. */
export function groupSupportsKind(group: Pick<Nip29Group, "supportedKinds"> | undefined, kind: number): boolean {
  return group?.supportedKinds?.includes(kind) ?? true;
}

export interface ChannelTreeRow {
  group: Nip29Group;
  /** 0 for a root. */
  depth: number;
}

/**
 * The channels in tree order, each parent before its subgroups. Siblings keep the
 * parent's `child` order, then the input's for any it doesn't list. A parent this
 * account can't see, or a cycle, leaves the channel at the root: none is ever lost.
 */
export function channelTree(groups: readonly Nip29Group[]): ChannelTreeRow[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const children = new Map<string, Nip29Group[]>();
  const roots: Nip29Group[] = [];
  for (const group of groups) {
    if (group.parentId && group.parentId !== group.id && byId.has(group.parentId)) {
      const siblings = children.get(group.parentId);
      if (siblings) siblings.push(group);
      else children.set(group.parentId, [group]);
    } else {
      roots.push(group);
    }
  }
  const rows: ChannelTreeRow[] = [];
  const placed = new Set<string>();
  const place = (group: Nip29Group, depth: number) => {
    if (placed.has(group.id)) return;
    placed.add(group.id);
    rows.push({ group, depth });
    const order = new Map((group.childIds ?? []).map((id, i) => [id, i]));
    const at = (g: Nip29Group) => order.get(g.id) ?? Infinity;
    const kids = [...(children.get(group.id) ?? [])].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
    for (const kid of kids) place(kid, depth + 1);
  };
  for (const root of roots) place(root, 0);
  for (const group of groups) place(group, 0); // members of a cycle
  return rows;
}

/**
 * Every child of `group`, in order. NIP-29 has the relay keep the parent's `child` list,
 * but zooid and pyramid store only what an edit says, so a channel naming this one as its
 * parent counts unlisted. A listed one this account can't see stays: a relay that does
 * keep the list refuses an edit without it.
 */
export function orderedChildIds(groups: readonly Nip29Group[], group: Nip29Group): string[] {
  const known = new Map(groups.map((g) => [g.id, g]));
  const listed = (group.childIds ?? []).filter((id) => {
    const child = known.get(id);
    return !child || child.parentId === group.id;
  });
  const unlisted = groups.filter((g) => g.parentId === group.id && g.id !== group.id).map((g) => g.id);
  return [...new Set([...listed, ...unlisted])];
}

/** The channels `id` may move under: not itself, nor anything already below it. */
export function possibleParents(groups: readonly Nip29Group[], id: string): Nip29Group[] {
  const below = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const g of groups) {
      if (g.parentId && below.has(g.parentId) && !below.has(g.id)) {
        below.add(g.id);
        grew = true;
      }
    }
  }
  return groups.filter((g) => !below.has(g.id));
}

export interface JoinRequest {
  /** The kind-9021 event. */
  id: string;
  groupId: string;
  pubkey: string;
  reason: string;
  createdAt: number;
}

const tagValue = (event: NostrRumor, name: string) => event.tags.find(([n, v]) => n === name && v)?.[1];
const taggedPubkeys = (event: NostrRumor) => event.tags.filter(([n, v]) => n === "p" && v).map(([, pubkey]) => pubkey);

/**
 * Join requests nobody has answered, newest first: each person's latest kind 9021 per
 * group, unless they are a member already or were added, removed or withdrew since.
 */
export function pendingJoinRequests(
  requests: readonly NostrRumor[],
  /** Kinds 9000, 9001 and 9022. */
  changes: readonly NostrRumor[],
  isMember: (groupId: string, pubkey: string) => boolean,
): JoinRequest[] {
  const key = (groupId: string, pubkey: string) => `${groupId}\u0000${pubkey}`;
  const settledAt = new Map<string, number>();
  for (const event of changes) {
    const groupId = tagValue(event, "h");
    if (!groupId) continue;
    for (const pubkey of event.kind === KIND_LEAVE_REQUEST ? [event.pubkey] : taggedPubkeys(event)) {
      const k = key(groupId, pubkey);
      settledAt.set(k, Math.max(settledAt.get(k) ?? 0, event.created_at));
    }
  }
  const latest = new Map<string, JoinRequest>();
  for (const event of requests) {
    const groupId = tagValue(event, "h");
    if (event.kind !== KIND_JOIN_REQUEST || !groupId) continue;
    const k = key(groupId, event.pubkey);
    if ((latest.get(k)?.createdAt ?? -1) >= event.created_at) continue;
    latest.set(k, { id: event.id, groupId, pubkey: event.pubkey, reason: event.content.trim(), createdAt: event.created_at });
  }
  return [...latest.entries()]
    .filter(([k, r]) => (settledAt.get(k) ?? -1) < r.createdAt && !isMember(r.groupId, r.pubkey))
    .map(([, r]) => r)
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
}

/**
 * The group's membership log (kinds 9000, 9001, 9022) as timeline notices. Someone
 * re-added while already in changes nothing worth a line; a removal the person asked
 * for (their own 9022, or their own 9001) is leaving.
 */
export function membershipEntries(events: readonly NostrRumor[]): MembershipTimelineEntry[] {
  const out: MembershipTimelineEntry[] = [];
  /** Members so far, by the role last given them. */
  const members = new Map<string, string>();
  /** Who asked to leave, and whether that has its line yet. */
  const leaving = new Map<string, boolean>();
  const ordered = [...events].sort((a, b) => a.created_at - b.created_at
    // A relay answers a 9022 in the same second.
    || Number(b.kind === KIND_LEAVE_REQUEST) - Number(a.kind === KIND_LEAVE_REQUEST)
    || (a.id < b.id ? -1 : 1));
  for (const event of ordered) {
    const add = (action: MembershipTimelineEntry["action"], pubkey: string, role?: string) => out.push({
      type: "membership",
      id: `membership:${event.id}:${pubkey}`,
      createdAt: event.created_at,
      action,
      members: [pubkey],
      ...(role ? { role } : {}),
    });
    if (event.kind === KIND_LEAVE_REQUEST) {
      // groups_relay publishes no 9001 for it, so a known member's request is the line.
      const known = members.delete(event.pubkey);
      if (known) add("left", event.pubkey);
      leaving.set(event.pubkey, known);
    } else if (event.kind === KIND_PUT_USER) {
      for (const [name, pubkey, ...roles] of event.tags) {
        if (name !== "p" || !pubkey) continue;
        // groups_relay names plain membership as a role, and repeats every admin's on each join.
        const role = roles.filter((r) => r && r !== "member").join(", ");
        if (role && role !== members.get(pubkey)) add("role", pubkey, role);
        else if (!members.has(pubkey)) add("joined", pubkey);
        members.set(pubkey, role);
        leaving.delete(pubkey);
      }
    } else if (event.kind === KIND_REMOVE_USER) {
      const selfRemoval = event.tags.some(([n]) => n === "self-removal"); // pyramid's mark
      for (const pubkey of taggedPubkeys(event)) {
        if (!leaving.get(pubkey)) add(selfRemoval || leaving.has(pubkey) || event.pubkey === pubkey ? "left" : "removed", pubkey);
        members.delete(pubkey);
        leaving.delete(pubkey);
      }
    }
  }
  return out;
}

/** Fold neighbouring notices of one kind into a single line. Role changes stay apart. */
export function foldMembership(entries: readonly ChannelTimelineEntry[]): ChannelTimelineEntry[] {
  const out: ChannelTimelineEntry[] = [];
  for (const entry of entries) {
    const prev = out[out.length - 1];
    if (
      entry.type === "membership" && prev?.type === "membership"
      && entry.action !== "role" && prev.action === entry.action
      && new Date(prev.createdAt * 1000).toDateString() === new Date(entry.createdAt * 1000).toDateString()
    ) {
      out[out.length - 1] = { ...prev, members: [...new Set([...prev.members, ...entry.members])] };
    } else {
      out.push(entry);
    }
  }
  return out;
}

/** Where an account stands in a group, as far as its relay has said. */
export type MembershipStatus =
  | "member"
  /** The last word on them is a 9001: they left, or were removed. */
  | "removed"
  /** Asked to join, unanswered. */
  | "pending"
  /** The relay serves the group and names them nowhere. */
  | "none"
  /** Nothing to go by: a cold or AUTH-gated read looks like this too. */
  | "unknown";

/**
 * NIP-29 membership: the latest of 9000 (put-user) and 9001 (remove-user) decides, then
 * their own 9021. Their own 9022 counts as a removal: groups_relay publishes no 9001 for it.
 */
export function membershipStatus(events: NostrRumor[], pubkey: string): MembershipStatus {
  let word: NostrRumor | undefined;
  let request: NostrRumor | undefined;
  let served = false;
  for (const event of events) {
    if (event.kind === KIND_GROUP_METADATA) served = true;
    else if (event.kind === KIND_JOIN_REQUEST && event.pubkey === pubkey) {
      if (!request || event.created_at > request.created_at) request = event;
    } else if (
      event.kind === KIND_LEAVE_REQUEST
        ? event.pubkey === pubkey
        : (event.kind === KIND_PUT_USER || event.kind === KIND_REMOVE_USER) && taggedPubkeys(event).includes(pubkey)
    ) {
      if (!word || event.created_at > word.created_at) word = event;
    }
  }
  if (word?.kind === KIND_PUT_USER) return "member";
  if (request && (!word || request.created_at > word.created_at)) return "pending";
  if (word) return "removed";
  return served ? "none" : "unknown";
}

/**
 * Whether a channel in the account's own list counts as joined. Asking to join puts it
 * there, so in a closed channel the list proves nothing once the relay has answered.
 */
export function listedAsMember(status: MembershipStatus | undefined, isClosed: boolean): boolean {
  if (status === "removed") return false;
  return !(isClosed && (status === "pending" || status === "none"));
}
