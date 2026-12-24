import { useEffect } from "react";

import { nip29ThreadReadKey, useReadStateActions } from "@/hooks/useReadState";
import { isReadingNow, onReadingResumed } from "@/lib/activeRooms";
import { usePageCovered } from "@/lib/settingsOverlay";

import type { NostrRumor } from "@/lib/nostrRumor";

/** Keep an open NIP-29 thread's own stamp at its newest reply. `root` undefined: none is open. */
export function useMarkNip29ThreadRead(
  root: Pick<NostrRumor, "id" | "created_at"> | undefined,
  replies: readonly Pick<NostrRumor, "created_at">[],
): void {
  const { markRead } = useReadStateActions();
  const covered = usePageCovered();
  const rootId = root?.id;
  const latest = replies.reduce((max, reply) => Math.max(max, reply.created_at), root?.created_at ?? 0);
  useEffect(() => {
    if (!rootId || covered) return;
    const stamp = () => {
      if (isReadingNow()) markRead(nip29ThreadReadKey(rootId), latest);
    };
    stamp();
    return onReadingResumed(stamp);
  }, [rootId, latest, covered, markRead]);
}
