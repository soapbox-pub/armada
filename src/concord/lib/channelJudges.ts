/**
 * How a Channel's timeline judges each post on the vsk-13 Roster: what collapses
 * (CORD-04 §8) and, on a restricted Channel, what its Writers ledger stands behind
 * (CORD-03 §1).
 */

import type { OpenedChat } from "@/concord/lib/chat";
import { citationSatisfied, type FoldedControl } from "@/concord/lib/control";
import type { AuthorityCitation } from "@/concord/lib/edition";
import { channelView } from "@/concord/lib/channelView";
import { forumRulesOf, mayCommentIn, type ForumRules } from "@/concord/lib/forumState";
import { KIND_COMMENT } from "@/concord/lib/kinds";
import type { OpenedEvent } from "@/concord/lib/stream";
import { awayAt, foldNicknameWinners, foldTimeouts, inTimeoutWindow, isMemberIn, kickedAwayIn, nicknameIdentities, picturePointer, timeoutRunning, type FoldedTimeout, type GuestbookHistory } from "@/concord/lib/guestbook";
import type { ImagePointer } from "@/concord/lib/types";
import { canActOnMember, channelPermissions, everyoneLocked, everyoneSends, hasPermission, mayName, outranksMember, Permissions } from "@/concord/lib/roles";
import { maySendKind } from "@/concord/lib/writerRights";
import { ledgerRestricted, lockedAt, postStands, readAddressQuiet, readAddressTakes, ridesWriterAddress, writerWindows } from "@/concord/lib/writers";

/** Posts inside their author's running Timeout, and, in an open Channel, posts whose author can't send there. */
export function timelineCollapse(
  control: FoldedControl | undefined,
  channelIdHex: string | null,
  timeouts: ReadonlyMap<string, FoldedTimeout>,
  nowMs: number,
  /** When a converted Channel went private (unix ms): a post from before was a public post (CORD-03 §2). */
  publicUntilMs?: number,
): ((m: OpenedChat) => boolean) | undefined {
  if (!control || !channelIdHex) return undefined;
  // A legacy Roster has no channel overwrites, but its Timeouts still run (Vector `post_silenced`).
  if (!control.rankedRoster && timeouts.size === 0) return undefined;
  const isPrivate = control.rankedRoster ? (control.channels.get(channelIdHex)?.isPrivate ?? false) : false;
  const open = control.rankedRoster === true && everyoneSends(control.roster, channelIdHex);
  // A post collapses while its time, or its newest edit's, falls in the window (CORD-04 §8).
  return (m: OpenedChat) =>
    inTimeoutWindow(timeouts.get(m.author), m.ms, nowMs) ||
    (m.editedMs !== undefined && inTimeoutWindow(timeouts.get(m.author), m.editedMs, nowMs)) ||
    (open && !(publicUntilMs !== undefined && m.ms < publicUntilMs) && (m.kind === KIND_COMMENT
      ? !mayCommentIn(control, m.author, channelIdHex)
      : (channelPermissions(control.roster, control.ownerHex, m.author, channelIdHex, isPrivate) & Permissions.SEND_MESSAGES) === 0n));
}

/**
 * Whose typing a Channel doesn't show: the banned, members a Kick or Leave has the
 * Guestbook holding away, a running Timeout, and, on the vsk-13 Roster, anyone who
 * can't send there. Judged as things stand, so a ban landing mid-signal drops it.
 */
export function typingSilenced(
  control: FoldedControl | undefined,
  channelIdHex: string,
  timeouts: ReadonlyMap<string, FoldedTimeout>,
  history: GuestbookHistory | undefined,
  nowMs: number,
): (author: string) => boolean {
  const isPrivate = control?.channels.get(channelIdHex)?.isPrivate ?? false;
  return (author) => {
    if (!control || author === control.ownerHex) return false;
    if (control.banned.has(author)) return true;
    if (history !== undefined && awayAt(history, author, nowMs)) return true;
    if (timeoutRunning(timeouts.get(author), nowMs)) return true;
    return control.rankedRoster === true && (channelPermissions(control.roster, control.ownerHex, author, channelIdHex, isPrivate) & Permissions.SEND_MESSAGES) === 0n;
  };
}

/**
 * Reactions a reader doesn't count (CORD-04 §8): one whose author lacks ADD_REACTIONS
 * in the Channel by the Roster as it stands. Ignored rather than deleted, so a Roster
 * that gives the bit back counts it again. Nothing on the legacy Roster.
 */
export function reactionIgnored(
  control: FoldedControl | undefined,
  channelIdHex: string | null,
): ((author: string) => boolean) | undefined {
  if (!control?.rankedRoster || !channelIdHex) return undefined;
  const isPrivate = control.channels.get(channelIdHex)?.isPrivate ?? false;
  const verdicts = new Map<string, boolean>();
  return (author: string) => {
    let ignored = verdicts.get(author);
    if (ignored === undefined) {
      ignored = (channelPermissions(control.roster, control.ownerHex, author, channelIdHex, isPrivate) & Permissions.ADD_REACTIONS) === 0n;
      verdicts.set(author, ignored);
    }
    return ignored;
  };
}

/** Whether `me` may react in the Channel (CORD-04 §8): always on the legacy Roster. */
export function reactsIn(control: FoldedControl | undefined, channelIdHex: string, me: string): boolean {
  return !reactionIgnored(control, channelIdHex)?.(me);
}

/**
 * May `actor` hide `author`'s message in this Channel (CORD-03 §3)? MANAGE_MESSAGES
 * resolves through the Channel's overwrites on the vsk-13 Roster, server-wide on
 * the legacy one; the outrank is server-wide either way (Vector `can_hide_in_channel`).
 */
export function mayHideIn(control: FoldedControl, actor: string, author: string, channelIdHex: string | undefined): boolean {
  const owner = control.ownerHex;
  if (!control.rankedRoster || !channelIdHex) return canActOnMember(control.roster, actor, owner, author, Permissions.MANAGE_MESSAGES);
  if (author === owner || !outranksMember(control.roster, actor, owner, author)) return false;
  const isPrivate = control.channels.get(channelIdHex)?.isPrivate ?? false;
  return (channelPermissions(control.roster, owner, actor, channelIdHex, isPrivate) & Permissions.MANAGE_MESSAGES) !== 0n;
}

/**
 * The members whose posts in an open Channel collapse for lacking SEND_MESSAGES there
 * (CORD-04 §8), for notifiers that can't resolve the Roster: exact, since anyone without
 * a Grant or member overwrite resolves as `@everyone` does, which in an open Channel sends.
 */
export function sendDeniedIn(control: FoldedControl | undefined, channelIdHex: string): string[] {
  if (!control?.rankedRoster || !everyoneSends(control.roster, channelIdHex)) return [];
  const isPrivate = control.channels.get(channelIdHex)?.isPrivate ?? false;
  const candidates = new Set<string>(control.roster.grants.map((g) => g.member));
  for (const o of control.roster.overwrites ?? []) if (o.target.kind === "member") candidates.add(o.target.id);
  return [...candidates]
    .filter((pk) => pk !== control.ownerHex && (channelPermissions(control.roster, control.ownerHex, pk, channelIdHex, isPrivate) & Permissions.SEND_MESSAGES) === 0n)
    .sort();
}

/**
 * Whose reactions in a Channel count, for notifiers that can't resolve the Roster
 * (CORD-04 §8): while a member with no Grant or overwrite may react there, the exact
 * list of those who can't (`reactDenied`); otherwise the only ones who can (`reactors`),
 * the owner included. Neither on the legacy Roster, or when everyone may.
 */
export function reactionGateIn(control: FoldedControl | undefined, channelIdHex: string): { reactDenied?: string[]; reactors?: string[] } {
  const ignored = reactionIgnored(control, channelIdHex);
  if (!control || !ignored) return {};
  const candidates = new Set<string>(control.roster.grants.map((g) => g.member));
  for (const o of control.roster.overwrites ?? []) if (o.target.kind === "member") candidates.add(o.target.id);
  candidates.delete(control.ownerHex);
  // Anyone without a Grant or member overwrite resolves as this key does.
  if (!ignored("0".repeat(64))) {
    const reactDenied = [...candidates].filter(ignored).sort();
    return reactDenied.length > 0 ? { reactDenied } : {};
  }
  return { reactors: [control.ownerHex, ...[...candidates].filter((pk) => !ignored(pk))].sort() };
}

/**
 * Who may post at a restricted Channel's read address (CORD-03 §1 "Held posts"), for
 * notifiers that listen there and hold no ledger: the owner and the members who manage
 * Channels, as {@link writerJudge} vouches for them. Undefined where the read address
 * takes everyone's posts, or where `@everyone` itself manages Channels. A writer's post
 * crossing a move is left out: it rings nobody, which a held post must never do the other way.
 */
export function restrictedPostersIn(control: FoldedControl | undefined, channelIdHex: string): string[] | undefined {
  if (!control?.writers || !ledgerRestricted(control.writers.get(channelIdHex))) return undefined;
  const manages = (pk: string) => !control.banned.has(pk) && hasPermission(control.roster, pk, Permissions.MANAGE_CHANNELS);
  if (manages("0".repeat(64))) return undefined;
  const out = new Set<string>([control.ownerHex]);
  for (const g of control.roster.grants) if (manages(g.member)) out.add(g.member);
  return [...out].sort();
}

/**
 * Who may post at a restricted Channel's writer address, for notifiers that hold no
 * ledger: the managers {@link restrictedPostersIn} names and every member the Roster
 * lets post there (CORD-03 §1 "What stands", the writer vouch). Exact, since in a
 * restricted Channel `@everyone` can't post, so only a Grant or a member's overwrite
 * lets anyone in. Undefined where the Channel takes posts from everyone.
 */
export function restrictedWritersIn(control: FoldedControl | undefined, channelIdHex: string): string[] | undefined {
  const posters = restrictedPostersIn(control, channelIdHex);
  if (!control || !posters || everyoneSends(control.roster, channelIdHex)) return undefined;
  const isPrivate = control.channels.get(channelIdHex)?.isPrivate ?? false;
  const out = new Set(posters);
  const candidates = new Set<string>(control.roster.grants.map((g) => g.member));
  for (const o of control.roster.overwrites ?? []) if (o.target.kind === "member") candidates.add(o.target.id);
  for (const pk of candidates) {
    if (control.banned.has(pk)) continue;
    if ((channelPermissions(control.roster, control.ownerHex, pk, channelIdHex, isPrivate) & Permissions.SEND_MESSAGES) !== 0n) out.add(pk);
  }
  return [...out].sort();
}

/**
 * Whose comments ring in a Channel, for notifiers that can't resolve the Roster: a comment
 * takes SEND_IN_THREADS or managing its posts, not SEND_MESSAGES, and a restricted
 * Channel takes one at its read address. While a member with no Grant or overwrite may
 * comment, the exact list of those who can't (`commentDenied`); otherwise the only ones
 * who can (`commenters`). Neither where posting is judged the same way: an open Channel
 * nobody is denied in, or a Locked one that is no Forum, where only writers comment. A
 * notifier given either judges a comment by it, and at a writer address also takes a poster's.
 */
export function commentGateIn(control: FoldedControl | undefined, channelIdHex: string): { commentDenied?: string[]; commenters?: string[] } {
  if (!control?.rankedRoster) return {};
  const metadata = control.channels.get(channelIdHex)?.metadata;
  if (everyoneLocked(control.roster, channelIdHex) && (!metadata || channelView(metadata) !== "forum")) return {};
  const candidates = new Set<string>(control.roster.grants.map((g) => g.member));
  for (const o of control.roster.overwrites ?? []) if (o.target.kind === "member") candidates.add(o.target.id);
  candidates.delete(control.ownerHex);
  const may = (pk: string) => mayCommentIn(control, pk, channelIdHex);
  // Anyone without a Grant or member overwrite resolves as this key does.
  if (may("0".repeat(64))) {
    const commentDenied = [...candidates].filter((pk) => !may(pk)).sort();
    const sameAsPosting = commentDenied.length === 0 && restrictedPostersIn(control, channelIdHex) === undefined && sendDeniedIn(control, channelIdHex).length === 0;
    return sameAsPosting ? {} : { commentDenied };
  }
  return { commenters: [control.ownerHex, ...[...candidates].filter(may)].sort() };
}

/** The running Timeouts (CORD-04 §8), judged against the Roster as it stands, as {@link useGuestbook} does. */
export function runningTimeouts(
  opened: OpenedEvent[],
  control: FoldedControl | undefined,
  communityId: Uint8Array,
  nowMs: number,
): { pk: string; fromSecs: number; until: number }[] {
  if (!control) return [];
  const folded = foldTimeouts(opened, {
    nowMs,
    ownerHex: control.ownerHex,
    banned: control.banned,
    mayTimeout: (actor, target, citation) =>
      canActOnMember(control.roster, actor, control.ownerHex, target, Permissions.MODERATE_MEMBERS) &&
      citationSatisfied(control, communityId, actor, citation),
  });
  return [...folded].filter(([, t]) => timeoutRunning(t, nowMs)).map(([pk, t]) => ({ pk, fromSecs: t.fromSecs, until: t.until })).sort((a, b) => (a.pk < b.pk ? -1 : 1));
}

/**
 * The Nicknames members go by (CORD-04 §10), as {@link useGuestbook} folds them: only the
 * live epoch's count, judged on the Roster as it stands; for notifiers naming a sender.
 */
export function communityNicknames(
  opened: OpenedEvent[],
  control: FoldedControl | undefined,
  communityId: Uint8Array,
  livePk: string,
  nowMs: number,
): Record<string, string> {
  return communityIdentities(opened, control, communityId, livePk, nowMs).nicknames;
}

/** A Community's Nicknames and the pictures riding them (CORD-04 §10), each sorted by pubkey for a stable config signature. */
export function communityIdentities(
  opened: OpenedEvent[],
  control: FoldedControl | undefined,
  communityId: Uint8Array,
  livePk: string,
  nowMs: number,
): { nicknames: Record<string, string>; pictures: Record<string, ImagePointer> } {
  if (!control) return { nicknames: {}, pictures: {} };
  const mayTimeout = (actor: string, target: string, citation: AuthorityCitation | undefined) =>
    canActOnMember(control.roster, actor, control.ownerHex, target, Permissions.MODERATE_MEMBERS) &&
    citationSatisfied(control, communityId, actor, citation);
  const timeouts = foldTimeouts(opened, { nowMs, ownerHex: control.ownerHex, banned: control.banned, mayTimeout });
  const { nicknames, pictures } = nicknameIdentities(foldNicknameWinners(opened.filter((e) => e.streamPk === livePk), {
    nowMs,
    banned: control.banned,
    timeouts,
    mayName: (actor, target, citation) =>
      mayName(control.roster, actor, control.ownerHex, target) &&
      (actor === target || citationSatisfied(control, communityId, actor, citation)),
  }));
  const byPubkey = <T,>(m: Map<string, T>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    nicknames: Object.fromEntries(byPubkey(nicknames)),
    pictures: Object.fromEntries(byPubkey(pictures).flatMap(([pk, p]) => {
      const pointer = picturePointer(p);
      return pointer ? [[pk, pointer]] : [];
    })),
  };
}

/** What a judge reads of a write: a chat row, or a call's signal (CORD-07 §4, §7). */
export type JudgedWrite = Pick<OpenedChat, "author" | "ms" | "kind" | "tags">;

/** How far past the ledger entry that moved an address a post crossing it still stands (CORD-03 §1). */
export const ENTRY_SKEW_MS = 10 * 60_000;

/**
 * A restricted Channel's judge (CORD-03 §1, Vector's `Judge`): a write stands by the
 * ledger, at an address that takes it from a writer who hadn't left, on a certificate
 * covering its kind, or on the Roster, from a member who manages the Channel or may
 * make it there and crossed a move of the ledger. In a Locked window every write is
 * judged so, reactions and deletions included, and the read address takes nothing
 * once its quiet span begins. Outside one, a comment also stands at the read address, from
 * a member the Roster lets comment: like a reaction, since a restricted Channel gates
 * posting, not commenting. `history` is the Guestbook; while it's unread,
 * membership and departures aren't judged.
 */
export function writerJudge(
  control: FoldedControl | undefined,
  channelIdHex: string | null,
  communityId: Uint8Array | undefined,
  history?: GuestbookHistory,
): { stands: (m: JudgedWrite) => boolean } | undefined {
  const ledger = channelIdHex ? control?.writers?.get(channelIdHex) : undefined;
  if (!control || !ledger || !communityId || !channelIdHex) return undefined;
  const owner = control.ownerHex;
  const manages = (pk: string) =>
    pk === owner || (!control.banned.has(pk) && hasPermission(control.roster, pk, Permissions.MANAGE_CHANNELS));
  const member = (pk: string) => history === undefined || isMemberIn(history, pk);
  const departed = (pk: string, at: number) => history !== undefined && awayAt(history, pk, at);
  const windows = writerWindows(ledger);
  const crossedAMove = (at: number, wepoch: number | undefined) => {
    const justPast = (edge: number) => edge <= at && at - edge < ENTRY_SKEW_MS;
    return windows.some((w) => (wepoch === undefined ? justPast(w.from) : w.epoch === wepoch && w.to !== undefined && justPast(w.to)));
  };
  const byLedger = (m: JudgedWrite, wepoch: number | undefined) => {
    const quiet = readAddressQuiet(ledger, m.ms);
    const open = readAddressTakes(ledger, m.ms);
    if (wepoch === undefined) return !ridesWriterAddress(m.kind, lockedAt(ledger, m.ms) || quiet) || (open && !quiet);
    const start = windows.find((w) => w.epoch === wepoch)?.from ?? 0;
    // Dated before its window, the key it rides wasn't given yet.
    if (open && m.ms >= start) return true;
    return (
      postStands(ledger, communityId, m) &&
      !(history !== undefined && kickedAwayIn(history, m.author, start, m.ms)) &&
      !departed(m.author, m.ms)
    );
  };
  const vouched = (m: JudgedWrite, wepoch: number | undefined) => {
    if (m.author === owner) return true;
    const writes = ledgerRestricted(ledger) && crossedAMove(m.ms, wepoch) && maySendKind(control, m.author, channelIdHex, m.kind);
    return (manages(m.author) || writes) && member(m.author) && !departed(m.author, m.ms);
  };
  const commentsInTheOpen = (m: JudgedWrite, wepoch: number | undefined) => {
    if (wepoch !== undefined || m.kind !== KIND_COMMENT || lockedAt(ledger, m.ms) || readAddressQuiet(ledger, m.ms)) return false;
    return member(m.author) && !departed(m.author, m.ms) && mayCommentIn(control, m.author, channelIdHex);
  };
  const stands = (m: JudgedWrite) => {
    if (control.banned.has(m.author) && m.author !== owner) return false;
    const tag = m.tags.find((t) => t[0] === "wepoch")?.[1];
    const wepoch = tag === undefined ? undefined : Number(tag);
    return byLedger(m, wepoch) || vouched(m, wepoch) || commentsInTheOpen(m, wepoch);
  };
  return { stands };
}

/**
 * Whether a Channel's timeline holds a post, for scans that run without its Guestbook
 * (unread badges, the rail dot): the timeline's {@link writerJudge}, not the read-address
 * posters, since a writer's post at the writer address stands and must badge.
 */
export function postHolder(
  control: FoldedControl | undefined,
  communityId: Uint8Array | undefined,
): (m: JudgedWrite, channelIdHex: string) => boolean {
  const judges = new Map<string, ReturnType<typeof writerJudge>>();
  return (m, channelIdHex) => {
    if (!judges.has(channelIdHex)) judges.set(channelIdHex, writerJudge(control, channelIdHex, communityId));
    const judge = judges.get(channelIdHex);
    return judge !== undefined && !judge.stands(m);
  };
}

/**
 * The timeline's rules for a Channel: posts the Roster collapses stay openable, and a
 * restricted Channel's posts its ledger doesn't stand behind are held from every
 * reader, managers included.
 */
export function timelineRules(
  collapse: ((m: OpenedChat) => boolean) | undefined,
  judge: { stands: (m: OpenedChat) => boolean } | undefined,
  ignoreReaction?: (author: string) => boolean,
  forum?: ForumRules,
): { collapse?: (m: OpenedChat) => boolean; hold?: (m: OpenedChat) => boolean; ignoreReaction?: (author: string) => boolean; forum?: ForumRules } {
  return {
    ...(collapse ? { collapse } : {}),
    ...(judge ? { hold: (m: OpenedChat) => !judge.stands(m) } : {}),
    ...(ignoreReaction ? { ignoreReaction } : {}),
    ...(forum ? { forum } : {}),
  };
}

/** One Channel's timeline rules, as its own timeline applies them. */
export function channelRules(
  control: FoldedControl | undefined,
  channelIdHex: string,
  communityId: Uint8Array | undefined,
  timeouts: ReadonlyMap<string, FoldedTimeout>,
  history: GuestbookHistory | undefined,
  nowMs: number,
  /** When a converted Channel went private (unix ms), as {@link timelineCollapse} takes it. */
  publicUntilMs?: number,
): ReturnType<typeof timelineRules> {
  return timelineRules(
    timelineCollapse(control, channelIdHex, timeouts, nowMs, publicUntilMs),
    writerJudge(control, channelIdHex, communityId, history),
    reactionIgnored(control, channelIdHex),
    forumRulesOf(control, channelIdHex),
  );
}

/**
 * Whether a community-wide pane (All messages, Threads, Mentions, Search) leaves a
 * post out: what its Channel holds or collapses. The reader's own posts are never left
 * out, as {@link foldTimeline} keeps them.
 */
export function ruledOut(rules: ReturnType<typeof timelineRules>, m: OpenedChat, self?: string): boolean {
  if (m.author === self) return false;
  return Boolean(rules.hold?.(m) || rules.collapse?.(m));
}
