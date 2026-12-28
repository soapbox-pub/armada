import { useNostr } from "@nostrify/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";

import { dropDeleted, useGroupDeletes } from "@/hooks/useGroupDeletes";
import { useNostrPublish } from "@/hooks/useNostrPublish";
import { recordAskedIds, useRefetchOnNewIds } from "@/hooks/useRefetchOnNewIds";
import { KIND_COMMENT, KIND_DELETE, KIND_GROUP_CHAT, KIND_THREAD } from "@/lib/nip29";
import { buildNip29CommentTags, buildNip29ThreadReplyTags, nip29ThreadRootOf, withNip29CommentPointer } from "@/lib/nip29Threads";

import { toChatMsg } from "@/components/chat/transport";
import type { ChatMsg } from "@/components/chat/transport";
import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";
import { isPublishQueuedError } from "@/lib/publishOutbox";
import { nowSecs } from "@/lib/relayClock";

/** Kind-9 thread replies name their root in `#e`; kind-1111 comments in `#E`. */
function threadFilters(ids: string[], groupId: string, window: Pick<NostrFilter, "since" | "limit">): NostrFilter[] {
  // A thread in no group ("") has comments only.
  if (!groupId) {
    return [
      { kinds: [KIND_COMMENT], "#E": ids, ...window },
      // Live, their deletions too: the wire carries only a group's.
      ...(window.since === undefined ? [] : [{ kinds: [KIND_DELETE], "#k": [String(KIND_COMMENT)], ...window }]),
    ];
  }
  // `#h` is REQUIRED: relay29 serves no filter with an `#E`/`#e` alone.
  return [
    { kinds: [KIND_GROUP_CHAT], "#e": ids, "#h": [groupId], ...window },
    { kinds: [KIND_COMMENT], "#E": ids, "#h": [groupId], ...window },
  ];
}

/**
 * Replies and counts for all visible messages in ONE batched query plus one live subscription,
 * exposed via `replyCountFor(id)` / `threadRepliesFor(id)` (thread shape: `nip29Threads.ts`).
 * `localReplies` are thread replies the caller already holds (the timeline's own kind-9s),
 * merged in so a reply the store has is never waiting on the relay. A `groupId` of "" is a
 * thread in no group.
 */
export function useGroupThreads(
  relayUrl: string | undefined,
  groupId: string | undefined,
  messageIds: string[],
  localReplies: readonly NostrRumor[] = EMPTY_RUMORS,
): {
  replyCountFor: (id: string) => number;
  threadRepliesFor: (rootId: string) => ChatMsg[];
} {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const queryKey = ["nip29", "reply-counts", relayUrl, groupId] as const;

  const idsSig = useMemo(() => [...messageIds].sort().join(","), [messageIds]);

  const query = useQuery<Map<string, NostrRumor[]>>({
    queryKey,
    queryFn: async ({ signal }) => {
      const ids = idsSig ? idsSig.split(",") : [];
      recordAskedIds(queryClient, queryKey, ids);
      if (!relayUrl || groupId === undefined || ids.length === 0) return new Map();
      const events = await nostr.relay(relayUrl).query(
        threadFilters(ids, groupId, { limit: ids.length * 20 }),
        { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
      );
      return bucketReplies(events);
    },
    enabled: Boolean(relayUrl && groupId !== undefined) && Boolean(idsSig),
    staleTime: 30_000,
  });
  useRefetchOnNewIds(queryKey, idsSig, Boolean(relayUrl && groupId !== undefined));

  useEffect(() => {
    if (!relayUrl || groupId === undefined || !idsSig) return;
    const ids = idsSig.split(",");
    const controller = new AbortController();

    (async () => {
      try {
        for await (const msg of nostr.relay(relayUrl).req(
          threadFilters(ids, groupId, { since: nowSecs() - 5 }),
          { signal: controller.signal },
        )) {
          if (msg[0] !== "EVENT") continue;
          const event = msg[2] as NostrEvent;
          if (event.kind === KIND_DELETE) {
            queryClient.setQueryData<Map<string, NostrRumor[]>>(queryKey, (old) => old && dropDeleted(old, event));
            continue;
          }
          const root = nip29ThreadRootOf(event);
          if (!root) continue;
          queryClient.setQueryData<Map<string, NostrRumor[]>>(queryKey, (old) => {
            const list = old?.get(root) ?? [];
            if (list.some((e) => e.id === event.id)) return old;
            const next = new Map(old);
            next.set(root, [...list, event]);
            return next;
          });
        }
      } catch {
        // Subscription ended (abort or relay closed).
      }
    })();

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nostr, relayUrl, groupId, idsSig, queryClient]);

  const isDeleted = useGroupDeletes(relayUrl, groupId);
  const merged = useMemo(() => {
    const fetched = [...(query.data?.values() ?? [])].flat();
    if (localReplies.length === 0 && !fetched.some(isDeleted)) return query.data;
    return bucketReplies([...localReplies, ...fetched].filter((e) => !isDeleted(e)));
  }, [query.data, localReplies, isDeleted]);

  const replyCountFor = useCallback(
    (id: string) => merged?.get(id)?.length ?? 0,
    [merged],
  );

  // Identity-cached so unchanged threads keep stable references for React.memo.
  const adapted = useMemo(() => {
    const out = new Map<string, ChatMsg[]>();
    for (const [rootId, events] of merged ?? []) {
      const sorted = [...events].sort((a, b) => a.created_at - b.created_at);
      out.set(rootId, sorted.map((e) => toChatMsg(e)));
    }
    return out;
  }, [merged]);

  const threadRepliesFor = useCallback(
    (rootId: string): ChatMsg[] => adapted.get(rootId) ?? EMPTY_REPLIES,
    [adapted],
  );

  return { replyCountFor, threadRepliesFor };
}

const EMPTY_REPLIES: ChatMsg[] = [];
const EMPTY_RUMORS: NostrRumor[] = [];

/**
 * Post a thread reply to the host relay (a kind-1111 comment under a kind-11 thread, else a kind 9); the live subscription folds the echo back,
 * so no optimistic insert. `composerTags` (mentions, hashtags, emoji, imeta, quotes) are merged
 * into the reply skeleton, minus `h`/`e`/`q` and duplicate `p`s.
 */
export function useSendThreadReply(relayUrl: string, groupId: string) {
  const { mutateAsync: createEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  return useCallback(
    async (root: NostrRumor, content: string, composerTags: string[][] = [], parent?: NostrRumor) => {
      const isComment = root.kind === KIND_THREAD;
      const send = (skeleton: string[][]) => createEvent({
        kind: isComment ? KIND_COMMENT : KIND_GROUP_CHAT,
        content: isComment ? withNip29CommentPointer(content, root, parent, relayUrl) : content,
        tags: withComposerTags(skeleton, composerTags, parent?.id ?? root.id),
        relay: relayUrl,
      });
      if (!isComment) {
        await send(buildNip29ThreadReplyTags(root, groupId, relayUrl));
      } else {
        // Some relays cap an event's indexable tags below what NIP-22 needs (relay29: 6). The
        // thread's author goes first, being in its event tags too; the comment answered must not be lost.
        for (const drop of COMMENT_TAG_DROPS) {
          try {
            await send(buildNip29CommentTags(root, groupId, relayUrl, { parent, drop }));
            break;
          } catch (error) {
            if (isPublishQueuedError(error)) throw error; // the outbox sends this one
            if (drop === COMMENT_TAG_DROPS.at(-1) || !/too many (indexable )?tags/i.test(relayErrorText(error))) throw error;
          }
        }
      }
      queryClient.invalidateQueries({ queryKey: ["nip29", "reply-counts", relayUrl, groupId] });
    },
    [createEvent, queryClient, relayUrl, groupId],
  );
}

/** Tags given up in turn to fit a relay's cap on indexable ones. */
const COMMENT_TAG_DROPS = ["", "P", "Pp", "Ppk"];

/** The composer's tags on a reply's own, whose thread structure wins. */
function withComposerTags(skeleton: string[][], composerTags: string[][], parentId: string): string[][] {
  const tags = [...skeleton];
  for (const tag of composerTags) {
    if (tag[0] === "h" || tag[0] === "e" || (tag[0] === "q" && tag[1] === parentId)) continue;
    // De-dupe mention p tags against the parent-author p tag.
    if (tag[0] === "p" && tags.some(([n, v]) => n === "p" && v === tag[1])) continue;
    tags.push(tag);
  }
  return tags;
}

/** Every message in a publish failure, which is an AggregateError when relays refused it. */
function relayErrorText(error: unknown): string {
  if (error instanceof AggregateError) return error.errors.map(relayErrorText).join("\n");
  return error instanceof Error ? error.message : String(error);
}

/** De-duped by reply id. A kind 9 that is not a thread reply is dropped. */
export function bucketReplies(events: Iterable<NostrRumor>): Map<string, NostrRumor[]> {
  const out = new Map<string, NostrRumor[]>();
  const seen = new Set<string>();
  for (const event of events) {
    if (seen.has(event.id)) continue;
    const root = nip29ThreadRootOf(event);
    if (!root) continue;
    seen.add(event.id);
    const list = out.get(root) ?? [];
    list.push(event);
    out.set(root, list);
  }
  return out;
}
