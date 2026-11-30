/**
 * Read a community from an invite bundle without joining it: the Control Plane
 * and each Channel's newest page, opened and folded in memory. Nothing is
 * written to ArmadaDB, nothing is published, and no stream key is registered
 * for NIP-42, so a relay that gates its reads shows the preview nothing.
 */

import { backfillStore, historyRelays } from "@/concord/lib/channelSync";
import { channelRules, mayHideIn } from "@/concord/lib/channelJudges";
import { foldTimeline, openChatBatch, type ChatModeration, type OpenedChat } from "@/concord/lib/chat";
import { citationSatisfied, type FoldedControl } from "@/concord/lib/control";
import { KIND_MESSAGE } from "@/concord/lib/kinds";
import type { Channel, Community } from "@/concord/lib/types";
import { clockNowMs } from "@/lib/relayClock";

import type { NostrEvent } from "nostr-tools";

/** Pages a preview reads per channel (50 wraps each). */
const PREVIEW_PAGES = 2;
const PREVIEW_TIMEOUT_MS = 12_000;

type PreviewNostr = Parameters<typeof backfillStore>[0];

/** The moderation a member's fold applies, from the Control fold alone. */
export function previewModeration(folded: FoldedControl, community: Community): ChatModeration {
  return {
    banned: folded.banned,
    canDelete: (deleter, author, action, channelIdHex) =>
      mayHideIn(folded, deleter, author, channelIdHex) && citationSatisfied(folded, community.id, deleter, action?.citation),
  };
}

/**
 * One channel's newest messages, oldest first, with bans, deletes, edits and the
 * channel's writer rules applied. Rows the flood heuristic or the Roster would
 * collapse are left out rather than shown collapsed.
 */
export async function readPreviewChannel(
  nostr: PreviewNostr,
  community: Community,
  channel: Channel,
  folded: FoldedControl | undefined,
  signal?: AbortSignal,
): Promise<OpenedChat[]> {
  const timeout = AbortSignal.any([AbortSignal.timeout(PREVIEW_TIMEOUT_MS), ...(signal ? [signal] : [])]);
  const wraps: NostrEvent[] = [];
  await backfillStore(nostr, historyRelays(community), channel, timeout, {
    maxPages: PREVIEW_PAGES,
    emptyOk: true,
    onPage: async (events) => {
      wraps.push(...events);
    },
  });
  if (wraps.length === 0) return [];
  // Not remembered: a preview's wraps would evict a member's working set.
  const opened = await openChatBatch(wraps, channel, { signal: timeout, remember: false });
  const rules = channelRules(folded, channel.idHex, community.id, new Map(), undefined, clockNowMs(), channel.publicUntil);
  const timeline = foldTimeline(opened, folded ? previewModeration(folded, community) : undefined, {
    collapse: rules.collapse,
    hold: rules.hold,
    ignoreReaction: rules.ignoreReaction,
  });
  return timeline.messages.filter(
    (m) => m.kind === KIND_MESSAGE && !timeline.quarantined.has(m.rumorId),
  );
}
