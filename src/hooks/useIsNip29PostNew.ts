import { useCallback } from "react";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useReadState } from "@/hooks/useReadState";
import { nip29ReadStamp } from "@/lib/nip29Read";

import type { ForumPost } from "@/concord/lib/forum";

/** Whether a thread in a NIP-29 threads list holds something unread. */
export function useIsNip29PostNew(relayUrl: string | undefined): (post: ForumPost) => boolean {
  const { user } = useCurrentUser();
  const { readState } = useReadState();
  const self = user?.pubkey;
  return useCallback((post) => {
    if (!relayUrl || !self || post.lastActivityBy === self) return false;
    const groupId = post.root.tags.find(([n, v]) => n === "h" && v)?.[1] ?? "";
    return post.lastActivityAt > nip29ReadStamp(readState, relayUrl, groupId, post.root);
  }, [relayUrl, self, readState]);
}
