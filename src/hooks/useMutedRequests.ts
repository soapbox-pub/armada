import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDmScopeInvalidation } from "@/hooks/useDmScopeInvalidation";
import { useMutedWordFilter } from "@/hooks/useMutedWords";
import { mutedWordFilterId, type MutedWordFilter } from "@/lib/mutedWords";
import { dm17IncomingAnyMuted } from "@/lib/nip17/dm17Store";

import type { ScreenedRow } from "@/hooks/useDmStrangerFilter";

/** A DM list row's newest message and, for NIP-17, its text. */
export interface MutableRow {
  conversation: string;
  latest?: { pubkey: string };
  plaintext?: string;
}

/**
 * Whether a row's newest message trips the muted words, judged on its decrypted
 * text: NIP-17's plaintext, else the kind-4 preview. Not yet decrypted is not muted.
 */
export function dmRowMutedWord(
  row: MutableRow,
  previews: Readonly<Record<string, string>>,
  mutedWord: MutedWordFilter | null,
): boolean {
  if (!mutedWord || !row.latest) return false;
  const text = row.plaintext ?? previews[row.conversation];
  return text !== undefined && mutedWord({ pubkey: row.latest.pubkey, content: text });
}

const NO_REQUESTS: readonly string[] = [];

/**
 * Request-tier conversations in which someone else sent anything tripping the muted words, left
 * out of the list (requests and Filtered alike). One whose newest message trips them is in at once; the rest
 * wait on a read of their stored NIP-17 history. Kind-4 history isn't decrypted here, so of it
 * only the newest message is judged.
 */
export function useMutedRequests(
  rows: readonly (ScreenedRow & MutableRow)[],
  previews: Readonly<Record<string, string>>,
): ReadonlySet<string> {
  const self = useCurrentUser().user?.pubkey;
  const mutedWord = useMutedWordFilter();
  const headMuted = useMemo(
    () => rows.filter((row) => dmRowMutedWord(row, previews, mutedWord)).map((row) => row.conversation),
    [rows, previews, mutedWord],
  );
  const toRead = useMemo(() => (mutedWord ? rows.filter((row) => row.latest) : []), [rows, mutedWord]);
  const signature = useMemo(
    () => toRead.map((row) => `${row.conversation}:${row.latest!.id}`).sort().join("|"),
    [toRead],
  );
  const filterId = mutedWordFilterId(mutedWord);
  const prefix = ["dm-muted-requests", self ?? "", filterId] as const;
  useDmScopeInvalidation(prefix, useMemo(() => toRead.map((row) => row.conversation), [toRead]));
  const { data = NO_REQUESTS } = useQuery<readonly string[]>({
    queryKey: [...prefix, signature],
    enabled: !!self && toRead.length > 0,
    staleTime: Infinity,
    gcTime: 60_000,
    // The last answer stands while a new message is read for, so a hidden request doesn't flash back.
    placeholderData: (previous, query) =>
      (query?.queryKey[1] === (self ?? "") && query.queryKey[2] === filterId ? previous : undefined),
    queryFn: async ({ signal }) => {
      const found = await Promise.all(toRead.map(async (row) =>
        (await dm17IncomingAnyMuted(self!, row.peers, mutedWord!, { head: row.latest!.id, signal }).catch(() => false)
          ? [row.conversation]
          : [])));
      return found.flat();
    },
  });
  return useMemo(() => new Set(mutedWord ? [...headMuted, ...data] : undefined), [mutedWord, headMuted, data]);
}
