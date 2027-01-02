import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDmScopeInvalidation } from "@/hooks/useDmScopeInvalidation";
import { dmReadKey, useReadStampsSig, useReadStateActions } from "@/hooks/useReadState";
import { mutedWordFilterId, type MutedWordFilter } from "@/lib/mutedWords";
import { countUnreadDm17Messages } from "@/lib/nip17/dm17Store";
import { dmAt } from "@/lib/nip17/protocol";
import { isUnreadAt } from "@/lib/readStateSync";

/** A NIP-17 conversation as the DM surfaces hold it. */
export interface MutedHeadSource {
  key: string;
  peers: string[];
  latest: { rumorId: string; author: string; createdAt: number; arrivedAt?: number; content: string };
}

/**
 * Whether a conversation whose newest message trips the muted words still has an unread message
 * that doesn't. Every unread mark judges a conversation by its newest message, so without this a
 * muted one would hide what came before it. False until read; a failed read counts as unread.
 */
export function useUnreadBehindMuted(
  conversations: readonly MutedHeadSource[],
  mutedWord: MutedWordFilter | null,
): (conversation: string) => boolean {
  const self = useCurrentUser().user?.pubkey;
  const { getLastRead } = useReadStateActions();
  const mutedHeads = useMemo(
    () => (mutedWord
      ? conversations.filter((c) =>
        c.latest.author !== self && mutedWord({ pubkey: c.latest.author, content: c.latest.content }))
      : []),
    [conversations, mutedWord, self],
  );
  const readSig = useReadStampsSig(useMemo(() => mutedHeads.map((c) => dmReadKey(c.key)), [mutedHeads]));
  const unread = useMemo(() => {
    void readSig;
    return mutedHeads.flatMap((c) => {
      const lastRead = getLastRead(dmReadKey(c.key));
      return isUnreadAt(dmAt(c.latest), lastRead) ? [{ ...c, lastRead }] : [];
    });
  }, [mutedHeads, getLastRead, readSig]);

  const filterId = mutedWordFilterId(mutedWord);
  const prefix = ["dm", "unread-behind-muted", self ?? "", filterId] as const;
  useDmScopeInvalidation(prefix, useMemo(() => unread.map((c) => c.key), [unread]));
  const { data } = useQuery<string[]>({
    queryKey: [...prefix, unread.map((c) => `${c.key}:${c.latest.rumorId}:${c.lastRead}`).sort().join("|")],
    enabled: !!self && unread.length > 0,
    staleTime: Infinity,
    gcTime: 60_000,
    placeholderData: (previous, query) =>
      (query?.queryKey[2] === (self ?? "") && query.queryKey[3] === filterId ? previous : undefined),
    queryFn: async ({ signal }) => {
      const found = await Promise.all(unread.map(async (c) => {
        const count = await countUnreadDm17Messages(self!, c.peers, c.lastRead, { signal, muted: mutedWord }).catch(() => 1);
        // Keyed by the stamp too, so an answer from before a read can't mark what was read since.
        return count > 0 ? [`${c.key}:${c.lastRead}`] : [];
      }));
      return found.flat();
    },
  });

  const behind = useMemo(() => new Set(unread.length > 0 ? data : undefined), [data, unread.length]);
  return useCallback(
    (conversation: string) => behind.size > 0 && behind.has(`${conversation}:${getLastRead(dmReadKey(conversation))}`),
    [behind, getLastRead],
  );
}
