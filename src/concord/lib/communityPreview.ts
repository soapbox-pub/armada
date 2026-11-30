/**
 * The community being previewed: one held in memory from an invite, opened in
 * the real community page without joining. `useCommunityEntry` falls back to it
 * after the live list and pending joins, so it never shadows a membership, and
 * the app-wide sync (`useJoinedCommunities`/`useLiveCommunities`) never sees it.
 * Nothing here is persisted or published.
 */
import { useSyncExternalStore } from "react";

import type { ParkedInvite } from "@/concord/hooks/useDirectInvites";
import type { CommunityListEntry } from "@/concord/lib/communityList";
import type { InviteBundle, ParsedInviteLink } from "@/concord/lib/invite";

/** How a preview is joined: an invite link's chain, or a Direct Invite's accept. */
export type PreviewSource =
  | { kind: "link"; invite: ParsedInviteLink; bundle: InviteBundle }
  | { kind: "direct"; invite: ParkedInvite };

export interface CommunityPreview {
  entry: CommunityListEntry;
  source: PreviewSource;
}

let current: CommunityPreview | undefined;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener must never break the store for the others.
    }
  }
}

/** Open `preview`, replacing any other: one community is previewed at a time. */
export function startCommunityPreview(preview: CommunityPreview): void {
  current = preview;
  notify();
}

/** End the preview of `communityId` (any, when omitted). */
export function endCommunityPreview(communityId?: string): void {
  if (!current || (communityId !== undefined && current.entry.community_id !== communityId)) return;
  current = undefined;
  notify();
}

let holds = 0;

/**
 * Held by the page showing the preview; the last release ends it, a task later so
 * a remount of the same page (StrictMode, a pane switch) keeps it.
 */
export function holdCommunityPreview(communityId: string): () => void {
  holds += 1;
  return () => {
    holds -= 1;
    setTimeout(() => {
      if (holds === 0) endCommunityPreview(communityId);
    }, 0);
  };
}

/** Dropped on logout (via `purgeClientStorage`): the entry carries the community root. */
export function clearCommunityPreview(): void {
  endCommunityPreview();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => current;

/** The preview, when it is of `communityId`. */
export function useCommunityPreview(communityId: string | undefined): CommunityPreview | undefined {
  const preview = useSyncExternalStore(subscribe, snapshot, snapshot);
  return communityId !== undefined && preview?.entry.community_id === communityId ? preview : undefined;
}
