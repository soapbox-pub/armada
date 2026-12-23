import { useNostr } from "@nostrify/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useEventStore } from "@/hooks/useEventStore";
import { groupAdmins, withoutDeleted } from "@/hooks/useGroupMessages";
import { useNostrPublish } from "@/hooks/useNostrPublish";
import { KIND_COMMENT, KIND_DELETE, KIND_GROUP_ADMINS, KIND_THREAD } from "@/lib/nip29";
import { buildNip29ThreadTags, nip29ThreadRootOf } from "@/lib/nip29Threads";
import { STORE_READ } from "@/lib/storeQuery";
import { useWireScopes } from "@/wire/useWireScopes";

import type { InfiniteData } from "@tanstack/react-query";
import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";

const PAGE_SIZE = 50;
/** Recent comments read for the threads they revive, however old. */
const RECENT_COMMENTS = 100;
const EMPTY: NostrRumor[] = [];

interface StoredThreads {
  threads: NostrRumor[];
  deletes: NostrRumor[];
  admins: Set<string>;
}

interface ThreadPage {
  threads: NostrRumor[];
  /** `until` for the page after this one; undefined at the end. */
  next: number | undefined;
}

/**
 * A group's NIP-7D threads (kind 11): what the store holds, then the host relay's,
 * page by page. The first page also resolves the roots of the newest comments, so an
 * old thread someone just answered is listed. Replies and counts are `useGroupThreads`'.
 */
export function useNip29ForumThreads(relayUrl: string, groupId: string, enabled: boolean) {
  const { nostr } = useNostr();
  const eventStore = useEventStore();
  const queryClient = useQueryClient();
  const storeKey = useMemo(() => ["nip29", "threads", relayUrl, groupId] as const, [relayUrl, groupId]);

  const local = useQuery<StoredThreads>({
    ...STORE_READ,
    queryKey: storeKey,
    queryFn: async () => {
      const store = await eventStore;
      const read = (filter: NostrFilter) => store.query([filter], { relay: relayUrl });
      const [threads, deletes, adminLists] = await Promise.all([
        read({ kinds: [KIND_THREAD], "#h": [groupId], limit: 200 }),
        read({ kinds: [KIND_DELETE], "#h": [groupId], limit: 200 }),
        read({ kinds: [KIND_GROUP_ADMINS], "#d": [groupId] }),
      ]);
      return { threads, deletes, admins: groupAdmins(adminLists) };
    },
    enabled,
    staleTime: 10_000,
  });

  useWireScopes((scopes) => {
    if (enabled && scopes.has(`nip29:${groupId}`)) void queryClient.invalidateQueries({ queryKey: storeKey });
  });

  const remote = useInfiniteQuery({
    queryKey: ["nip29", "threads-relay", relayUrl, groupId],
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }): Promise<ThreadPage> => {
      const query = (filter: NostrFilter) => nostr.relay(relayUrl).query(
        [filter],
        { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
      );
      const first = pageParam === undefined;
      const [page, comments] = await Promise.all([
        query({ kinds: [KIND_THREAD], "#h": [groupId], limit: PAGE_SIZE, ...(first ? {} : { until: pageParam }) }),
        // A refusal here costs only the revived threads.
        first
          ? query({ kinds: [KIND_COMMENT], "#h": [groupId], "#K": [String(KIND_THREAD)], limit: RECENT_COMMENTS }).catch(() => [])
          : [],
      ]);
      const have = new Set(page.map((e) => e.id));
      const missing = [...new Set(comments.map(nip29ThreadRootOf))].filter((id): id is string => !!id && !have.has(id));
      const revived = missing.length > 0
        ? await query({ ids: missing, kinds: [KIND_THREAD], "#h": [groupId], limit: missing.length }).catch(() => [])
        : [];
      const oldest = page.reduce((min, e) => Math.min(min, e.created_at), Infinity);
      return { threads: [...page, ...revived], next: page.length >= PAGE_SIZE ? oldest - 1 : undefined };
    },
    getNextPageParam: (last) => last.next,
    enabled,
    staleTime: 30_000,
    retry: false,
  });

  const threads = useMemo(() => {
    const byId = new Map<string, NostrRumor>();
    for (const e of local.data?.threads ?? EMPTY) byId.set(e.id, e);
    for (const page of remote.data?.pages ?? []) for (const e of page.threads) byId.set(e.id, e);
    const all = [...byId.values()].filter((e) => e.tags.some(([n, v]) => n === "h" && v === groupId));
    return local.data ? withoutDeleted(all, local.data.deletes, local.data.admins) : all;
  }, [local.data, remote.data, groupId]);

  const { fetchNextPage } = remote;
  const loadOlder = useCallback(async () => {
    await fetchNextPage();
    return 0;
  }, [fetchNextPage]);

  /** Drop a thread a moderator just had the relay delete (9005), which leaves no kind 5 behind. */
  const forget = useCallback((id: string) => {
    const without = <T extends { threads: NostrRumor[] }>(from: T): T =>
      ({ ...from, threads: from.threads.filter((e) => e.id !== id) });
    queryClient.setQueryData<StoredThreads>(storeKey, (old) => old && without(old));
    queryClient.setQueryData<InfiniteData<ThreadPage>>(["nip29", "threads-relay", relayUrl, groupId], (old) =>
      old && { ...old, pages: old.pages.map(without) });
  }, [queryClient, storeKey, relayUrl, groupId]);

  return {
    threads,
    // An empty store proves nothing until the relay has answered.
    isLoading: threads.length === 0 && (local.isLoading || remote.isLoading),
    hasMore: remote.hasNextPage,
    isLoadingOlder: remote.isFetchingNextPage,
    loadOlder,
    forget,
  };
}

/** Publish a NIP-7D thread to the group's host relay. `composerTags` carry mentions, emoji and media. */
export function useCreateNip29Thread(relayUrl: string, groupId: string) {
  const { mutateAsync: publish } = useNostrPublish();
  const queryClient = useQueryClient();
  return useCallback(
    async (title: string, content: string, composerTags: string[][] = []): Promise<NostrEvent> => {
      const event = await publish({
        kind: KIND_THREAD,
        content,
        tags: [...buildNip29ThreadTags(title, groupId), ...composerTags.filter(([n]) => n !== "h" && n !== "title")],
        relay: relayUrl,
      });
      void queryClient.invalidateQueries({ queryKey: ["nip29", "threads", relayUrl, groupId] });
      return event;
    },
    [publish, queryClient, relayUrl, groupId],
  );
}
