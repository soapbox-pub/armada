/**
 * "Ana joined the community" lines, derived from the Guestbook (CORD-02 §5) rather
 * than published: every member already holds the same Joins, so each device draws
 * the same lines in the same Channel, and a reload can't announce anyone twice.
 */

import { isSameDay } from "@/components/chat/dayLabel";
import type { ChannelTimelineEntry, MemberJoinedTimelineEntry } from "@/components/chat/channelTimeline";
import { gateState, welcomeChannels } from "@/concord/lib/approvalGate";
import { channelPosition, compareChannelOrder } from "@/concord/lib/channelOrder";
import { channelView } from "@/concord/lib/channelView";
import type { FoldedControl } from "@/concord/lib/control";
import type { CoalescedMember } from "@/concord/lib/guestbook";
import { sentDuringMembership } from "@/concord/lib/membershipFloor";
import { systemChannelChoice, type SystemChannelChoice } from "@/concord/lib/systemChannel";
import { clockNowMs } from "@/lib/relayClock";

const publicChats = (folded: FoldedControl) =>
  [...folded.channels.values()].filter((c) => !c.deleted && !c.isPrivate && channelView(c.metadata) === "chat");

/**
 * The Community's own choice for join lines, `null` for none. A pointer at anything but a
 * public chat Channel is no choice: `undefined`, the automatic one.
 */
export function chosenAnnouncementChannel(folded: FoldedControl | undefined): SystemChannelChoice {
  const chosen = systemChannelChoice(folded?.metadata);
  if (!folded || !chosen) return chosen;
  return publicChats(folded).some((c) => c.channelIdHex === chosen) ? chosen : undefined;
}

/**
 * The Channel joins are announced in: the one the Community chose (none if it chose
 * none) while that is a public chat Channel, else the welcome Channel while approval to
 * post is on, else a public chat Channel named "general", else the first public chat
 * Channel in sidebar order. Read off the Control fold alone, so every member picks the same one.
 */
export function announcementChannel(folded: FoldedControl | undefined): string | undefined {
  if (!folded) return undefined;
  const chosen = chosenAnnouncementChannel(folded);
  if (chosen !== undefined) return chosen ?? undefined;
  const chat = publicChats(folded);
  if (gateState(folded).on) {
    const welcome = welcomeChannels(folded).find((id) => chat.some((c) => c.channelIdHex === id));
    if (welcome) return welcome;
  }
  const ordered = chat
    .map((c) => ({ idHex: c.channelIdHex, name: c.name, position: channelPosition(c.metadata) }))
    .sort((a, b) => compareChannelOrder(a, b) || a.idHex.localeCompare(b.idHex));
  return (ordered.find((c) => c.name.trim().toLowerCase() === "general") ?? ordered[0])?.idHex;
}

/**
 * One line per member whose standing entry is their own Join: at most one each, at
 * their latest Join. Joins a Refounding carried over, the owner, banned members and
 * anyone who joined before the viewer (`viewerJoinedMs`, the vault's `added_at`) are
 * not announced: those were already members when the viewer arrived.
 */
export function joinAnnouncements(
  coalesced: ReadonlyMap<string, CoalescedMember>,
  folded: Pick<FoldedControl, "banned" | "ownerHex">,
  viewerJoinedMs: number | undefined,
  nowMs: number = clockNowMs(),
): MemberJoinedTimelineEntry[] {
  const out: MemberJoinedTimelineEntry[] = [];
  for (const m of coalesced.values()) {
    if (m.state !== "join" || m.fromSnapshot || m.pubkey === folded.ownerHex || folded.banned.has(m.pubkey)) continue;
    if (!sentDuringMembership(m.ms, viewerJoinedMs)) continue;
    // A Join may be dated up to an hour ahead (the Guestbook's skew allowance); its line
    // goes no later than now, or it would sit under every message until then.
    out.push({ type: "member-joined", id: `member-joined:${m.rumorId}`, createdAt: Math.floor(Math.min(m.ms, nowMs) / 1000), members: [m.pubkey] });
  }
  return out;
}

/**
 * Folds runs of adjacent join lines on one day into one, so a wave of joins reads as
 * one line rather than burying the chat. Returns `entries` itself when nothing folds.
 */
export function groupMemberJoins(entries: readonly ChannelTimelineEntry[]): readonly ChannelTimelineEntry[] {
  let out: ChannelTimelineEntry[] | undefined;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const prev = out ? out[out.length - 1] : entries[i - 1];
    if (entry.type === "member-joined" && prev?.type === "member-joined" && isSameDay(prev.createdAt, entry.createdAt)) {
      out ??= entries.slice(0, i);
      out[out.length - 1] = { ...prev, members: [...prev.members, ...entry.members] };
      continue;
    }
    out?.push(entry);
  }
  return out ?? entries;
}
