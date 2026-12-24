import { useCallback, useMemo } from "react";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { channelReadKey, useReadStampsSig, useReadStateGetter } from "@/hooks/useReadState";
import { nip29ReadStamp, nip29ThreadStampKey } from "@/lib/nip29Read";

import type { ForumPost } from "@/concord/lib/forum";

const groupIdOf = (post: ForumPost) => post.root.tags.find(([n, v]) => n === "h" && v)?.[1] ?? "";

/** Whether one of `posts`, a NIP-29 threads list, holds something unread. Changes only when a stamp of theirs moves. */
export function useIsNip29PostNew(relayUrl: string | undefined, posts: readonly ForumPost[]): (post: ForumPost) => boolean {
  const { user } = useCurrentUser();
  const readStateNow = useReadStateGetter();
  const self = user?.pubkey;
  const stampKeys = useMemo(
    () => (relayUrl
      ? [...new Set(posts.flatMap((post) => [channelReadKey(relayUrl, groupIdOf(post)), nip29ThreadStampKey(post.root)]))]
      : []),
    [relayUrl, posts],
  );
  const stamps = useReadStampsSig(stampKeys);
  return useCallback((post) => {
    void stamps; // a new identity when one of them moves
    if (!relayUrl || !self || post.lastActivityBy === self) return false;
    return post.lastActivityAt > nip29ReadStamp(readStateNow(), relayUrl, groupIdOf(post), post.root);
  }, [relayUrl, self, readStateNow, stamps]);
}
