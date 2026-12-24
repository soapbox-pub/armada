import { useNostr } from "@nostrify/react";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";

import { bucketReplies } from "@/hooks/useThread";
import { toChatMsg } from "@/components/chat/transport";
import { KIND_COMMENT, KIND_DELETE, KIND_DELETE_EVENT, KIND_THREAD } from "@/lib/nip29";
import { nip29ThreadRootOf } from "@/lib/nip29Threads";
import { nowSecs } from "@/lib/relayClock";

import type { ChatMsg } from "@/components/chat/transport";
import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";

const THREADS = 100;
const COMMENTS = 200;
const NO_THREADS: NostrRumor[] = [];
const NO_REPLIES: ChatMsg[] = [];

interface ServerThreads {
  threads: NostrRumor[];
  replies: Map<string, ChatMsg[]>;
}

export function serverThreadsKey(relayUrl: string | undefined) {
  return ["nip29", "server-threads", relayUrl] as const;
}

/**
 * Every NIP-7D thread on a relay. Flotilla starts threads in "General" by default, a
 * kind 11 with no `h` that no channel's read can return. Asked for both without a group and by
 * the channels' ids, since relay29 answers no filter that names no group.
 */
export function useServerThreads(relayUrl: string | undefined, groupIds: readonly string[]) {
  const { nostr } = useNostr();
  const idsKey = useMemo(() => [...groupIds].sort().join(","), [groupIds]);
  const query = useQuery<ServerThreads>({
    queryKey: [...serverThreadsKey(relayUrl), idsKey],
    queryFn: async ({ signal }) => {
      const ids = idsKey ? idsKey.split(",") : [];
      let answered = false;
      const read = async (filter: NostrFilter): Promise<NostrEvent[]> => {
        const shapes = ids.length > 0 ? [filter, { ...filter, "#h": ids }] : [filter];
        const pages = await Promise.all(shapes.map((shape) => nostr.relay(relayUrl!)
          .query([shape], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
          .then((events) => {
            answered = true;
            return events;
          }, () => [])));
        return [...new Map(pages.flat().map((e) => [e.id, e])).values()];
      };
      const [page, recent] = await Promise.all([
        read({ kinds: [KIND_THREAD], limit: THREADS }),
        read({ kinds: [KIND_COMMENT], "#K": [String(KIND_THREAD)], limit: COMMENTS }),
      ]);
      if (!answered) throw new Error("no answer");
      const have = new Set(page.map((e) => e.id));
      // An old thread someone just answered belongs in the list.
      const missing = [...new Set(recent.map(nip29ThreadRootOf))].filter((id): id is string => !!id && !have.has(id));
      const revived = missing.length > 0 ? await read({ ids: missing, kinds: [KIND_THREAD], limit: missing.length }) : [];
      const threads = [...page, ...revived].filter((e) => e.kind === KIND_THREAD);
      const comments = threads.length > 0
        ? await read({ kinds: [KIND_COMMENT], "#E": threads.map((e) => e.id), limit: 500 })
        : [];
      const replies = new Map<string, ChatMsg[]>();
      for (const [root, events] of bucketReplies([...recent, ...comments])) {
        replies.set(root, events.sort((a, b) => a.created_at - b.created_at).map((e) => toChatMsg(e)));
      }
      return { threads, replies };
    },
    enabled: Boolean(relayUrl),
    staleTime: 15_000,
    refetchInterval: 60_000,
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === relayUrl ? prev : undefined),
    retry: 1,
  });
  // Someone else's thread or comment re-reads the page, once per burst; the poll covers a dead socket.
  const { refetch } = query;
  useEffect(() => {
    if (!relayUrl) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const base: NostrFilter = { kinds: [KIND_THREAD, KIND_COMMENT, KIND_DELETE, KIND_DELETE_EVENT], since: nowSecs() };
    for (const filter of idsKey ? [base, { ...base, "#h": idsKey.split(",") }] : [base]) void (async () => {
      try {
        for await (const msg of nostr.relay(relayUrl).req([filter], { signal: controller.signal })) {
          if (msg[0] !== "EVENT") continue;
          timer ??= setTimeout(() => {
            timer = undefined;
            void refetch();
          }, 1_500);
        }
      } catch {
        // Ended, aborted, or a shape this relay refuses.
      }
    })();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [nostr, relayUrl, idsKey, refetch]);
  const replies = query.data?.replies;
  const repliesFor = useCallback((id: string) => replies?.get(id) ?? NO_REPLIES, [replies]);
  return { threads: query.data?.threads ?? NO_THREADS, repliesFor, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
