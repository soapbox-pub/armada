import type { SealedEmoji } from "@/concord/lib/emojiSet";
import { useNostr } from "@nostrify/react";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useEventStore } from "@/hooks/useEventStore";
import { dropDeleted, useGroupDeletes } from "@/hooks/useGroupDeletes";
import { useMutedPubkeys } from "@/hooks/useMuteList";
import { useNostrPublish } from "@/hooks/useNostrPublish";
import { recordAskedIds, useRefetchOnNewIds } from "@/hooks/useRefetchOnNewIds";
import { toast } from "@/hooks/useToast";
import { t } from "@/i18n";
import { KIND_DELETE, KIND_REACTION, relayRejectionMessage } from "@/lib/nip29";
import { isPublishQueuedError } from "@/lib/publishOutbox";
import { isFinalRefusal } from "@/lib/relayRefusal";

import { setCapped, type MessageReactions } from "@/components/chat/transport";
import type { NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";
import { nowSecs } from "@/lib/relayClock";

/**
 * A NIP-25 reaction by display key: `+`/empty → 👍, `-` → 👎; NIP-30 emoji keep `:shortcode:`
 * with the image URL from the `emoji` tag.
 */
export interface ReactionTally {
  key: string;
  /** This chip, by key and image ({@link reactionGroup}): two `:party:` of different images are two chips. */
  id?: string;
  /** Custom emoji image URL when the key is a `:shortcode:`. */
  url?: string;
  /** Distinct pubkeys that reacted in this chip. */
  count: number;
  pubkeys: string[];
  /**
   * Per reactor, parallel to {@link pubkeys}: the image their own reaction named.
   * Lets the media hold show a trusted reactor's image rather than whoever was first.
   */
  urls?: (string | undefined)[];
  /** Per reactor, parallel to {@link pubkeys}: the community emoji their reaction carried, keys and all. */
  sealed?: (SealedEmoji | undefined)[];
  mine: boolean;
  /** The user's reaction event id in this chip (to retract it). */
  mineEventId?: string;
}

export interface ReactInput {
  key: string;
  /** Raw content to publish (e.g. `+`, the emoji, or `:shortcode:`). */
  content: string;
  emojiUrl?: string;
  /**
   * Joining a chip: the community emoji it is drawn with, keys and all (CORD-04 §11), or
   * `null` for one drawn by its URL alone, so the reaction counts in that chip. Unset, a
   * Concord transport takes the keys to `emojiUrl` from the Emoji Sets the user holds.
   */
  sealed?: SealedEmoji | null;
  /** Remove the user's prior reaction instead (NIP-09 kind-5 deletion). */
  mineEventId?: string;
}

/** NIP-30 `["emoji", code, url]` tag for a `:shortcode:` reaction. Shared by NIP-29 and Concord. */
export function customEmojiReactionTags(content: string, emojiUrl?: string): string[][] {
  if (emojiUrl && content.startsWith(":") && content.endsWith(":")) {
    return [["emoji", content.slice(1, -1), emojiUrl]];
  }
  return [];
}

export function reactionKey(event: NostrRumor): string {
  return reactionContentKey(event.content);
}

/**
 * The chip a reaction counts toward: its key, and for a custom emoji the image too, so
 * two `:party:` drawn by different images aren't counted as one and shown with whichever
 * came first. A community emoji is told by its `ox` (CORD-04 §11), any other by its URL.
 * JSON, so no reaction's text can spell another chip's, nor a URL an `ox`.
 */
export function reactionGroup(key: string, image: { ox?: string; url?: string } = {}): string {
  return JSON.stringify(image.ox ? [key, "ox", image.ox] : image.url ? [key, "url", image.url] : [key]);
}

/** NIP-30: only the `emoji` tag naming a `:shortcode:` reaction's own shortcode is its image. */
export function reactionEmojiUrl(content: string, tags: readonly string[][]): string | undefined {
  const code = /^:(.+):$/.exec(content)?.[1];
  return code === undefined ? undefined : tags.find((t) => t[0] === "emoji" && t[1] === code)?.[2];
}

export function reactionContentKey(content: string): string {
  if (content === "+" || content === "") return "👍";
  if (content === "-") return "👎";
  return content;
}

/** `muted` reactors are dropped before counting, so counts, names and `mine` agree. */
export function tallyReactions(
  reactions: NostrRumor[],
  userPubkey: string | undefined,
  muted: ReadonlySet<string>,
): ReactionTally[] {
  // One reaction per (pubkey, chip); the latest event wins.
  const latest = new Map<string, NostrRumor>();
  for (const reaction of reactions) {
    if (muted.has(reaction.pubkey)) continue;
    const key = `${reaction.pubkey}:${reactionGroup(reactionKey(reaction), { url: reactionEmojiUrl(reaction.content, reaction.tags) })}`;
    const existing = latest.get(key);
    if (!existing || reaction.created_at > existing.created_at) {
      latest.set(key, reaction);
    }
  }

  const byKey = new Map<string, ReactionTally>();
  for (const reaction of latest.values()) {
    const key = reactionKey(reaction);
    const url = reactionEmojiUrl(reaction.content, reaction.tags);
    const group = reactionGroup(key, { url });
    const tally = byKey.get(group) ?? { key, id: group, url, count: 0, pubkeys: [], mine: false };
    tally.count += 1;
    tally.pubkeys.push(reaction.pubkey);
    if (url && !tally.url) tally.url = url;
    if (userPubkey && reaction.pubkey === userPubkey) {
      tally.mine = true;
      tally.mineEventId = reaction.id;
    }
    byKey.set(group, tally);
  }

  return [...byKey.values()].sort((a, b) => b.count - a.count);
}

/** Stable empty prop for messages without reactions. */
const EMPTY_TALLIES: ReactionTally[] = [];

/**
 * Live events are mirrored to the store asynchronously, so a fresh reaction may be missing
 * from a store read; after this long, missing means deleted.
 */
const MIRROR_GRACE_SECONDS = 60;

function reactionsKey(relayUrl: string | undefined, groupId: string | undefined) {
  return ["nip29", "reactions", relayUrl, groupId] as const;
}

function reactionFilters(ids: string[], groupId: string, window: Pick<NostrFilter, "since" | "limit">): NostrFilter[] {
  // `#h` is REQUIRED: relay29 serves no filter with an `#e` alone. "" is a thread in no group.
  return [{ kinds: [KIND_REACTION], "#e": ids, ...(groupId ? { "#h": [groupId] } : {}), ...window }];
}

/**
 * NIP-25 reactions for a whole NIP-29 group in ONE batched `#e` query over the visible ids
 * (like Concord's `useConcordReactions`), with `reactionsFor(id)` per row. Local-first from the
 * store, then a background refresh + one live subscription.
 */
export function useGroupReactions(
  relayUrl: string | undefined,
  groupId: string | undefined,
  messageIds: string[],
  opts?: {
    /** Messages cache key for resolving targets at click time; Buzz channels pass their own. */
    messagesKey?: readonly unknown[];
    /** Finds a target the messages cache doesn't hold, such as a thread's comment. */
    targetOf?: (id: string) => NostrRumor | undefined;
  },
): { reactionsFor: (id: string) => MessageReactions } {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutedPubkeys } = useMutedPubkeys();
  const eventStore = useEventStore();
  const { mutateAsync: createEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const queryKey = reactionsKey(relayUrl, groupId);

  // Stable primitive dep.
  const idsSig = useMemo(() => [...messageIds].sort().join(","), [messageIds]);

  const reactionsQuery = useQuery<Map<string, NostrRumor[]>>({
    queryKey,
    queryFn: async ({ signal }) => {
      const ids = idsSig ? idsSig.split(",") : [];
      recordAskedIds(queryClient, queryKey, ids);
      if (!relayUrl || groupId === undefined || ids.length === 0) return new Map();
      const store = await eventStore;

      // Cap so each per-id index cursor stops early (scan cost scales with the window).
      const limit = ids.length * 20;

      // `h`-tagged, so stored in the relay's tenant, not `main`.
      const cached = await store.query(reactionFilters(ids, groupId, { limit }), { relay: relayUrl });

      // Not awaited — never gates render.
      void (async () => {
        if (signal.aborted) return;
        try {
          const fresh = await nostr.relay(relayUrl).query(
            reactionFilters(ids, groupId, { limit }),
            { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
          );
          if (signal.aborted || fresh.length === 0) return;
          queryClient.setQueryData<Map<string, NostrRumor[]>>(queryKey, (old) =>
            mergeReactions(old, fresh),
          );
        } catch {
          // Best-effort; the local-first result already rendered.
        }
      })();

      // Union with the cache, but let the store PRUNE settled reactions: NIP-09 deletes show up only
      // as absence, and a fresh reaction may not be mirrored yet (see MIRROR_GRACE_SECONDS).
      const prev = queryClient.getQueryData<Map<string, NostrRumor[]>>(queryKey);
      const settledBefore = nowSecs() - MIRROR_GRACE_SECONDS;
      const unmirrored: NostrRumor[] = [];
      if (prev) {
        const cachedIds = new Set(cached.map((e) => e.id));
        for (const list of prev.values()) {
          for (const e of list) {
            if (cachedIds.has(e.id) || e.created_at < settledBefore) continue;
            unmirrored.push(e);
          }
        }
      }
      return mergeReactions(groupReactionsByTarget(cached), unmirrored);
    },
    enabled: Boolean(relayUrl && groupId !== undefined) && Boolean(idsSig),
    staleTime: 15_000,
  });
  useRefetchOnNewIds(queryKey, idsSig, Boolean(relayUrl && groupId !== undefined));

  useEffect(() => {
    if (!relayUrl || groupId === undefined || !idsSig) return;
    const ids = idsSig.split(",");
    const controller = new AbortController();

    (async () => {
      try {
        for await (const msg of nostr.relay(relayUrl).req(
          [
            ...reactionFilters(ids, groupId, { since: nowSecs() - 5 }),
            // The wire carries a group's deletions; outside one they are asked for here.
            ...(groupId ? [] : [{ kinds: [KIND_DELETE], "#k": [String(KIND_REACTION)], since: nowSecs() - 5 }]),
          ],
          { signal: controller.signal },
        )) {
          if (msg[0] !== "EVENT") continue;
          const event = msg[2] as NostrRumor;
          if (event.kind === KIND_DELETE) {
            queryClient.setQueryData<Map<string, NostrRumor[]>>(queryKey, (old) => old && dropDeleted(old, event));
            continue;
          }
          queryClient.setQueryData<Map<string, NostrRumor[]>>(queryKey, (old) =>
            mergeReactions(old, [event]),
          );
        }
      } catch {
        // Subscription ended (abort or relay closed).
      }
    })();

    return () => controller.abort();
    // queryKey is derived from relayUrl + groupId, both already deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nostr, relayUrl, groupId, idsSig, queryClient]);

  const react = useMutation({
    // Drop removals up front, or the grace window would keep them on screen.
    onMutate: ({ mineEventId }: { target: NostrRumor } & ReactInput) => {
      if (!mineEventId) return;
      queryClient.setQueryData<Map<string, NostrRumor[]>>(queryKey, (old) => {
        if (!old) return old;
        const next = new Map<string, NostrRumor[]>();
        for (const [target, list] of old) {
          const kept = list.filter((e) => e.id !== mineEventId);
          if (kept.length > 0) next.set(target, kept);
        }
        return next;
      });
    },
    mutationFn: async ({ target, content, emojiUrl, mineEventId }: { target: NostrRumor } & ReactInput) => {
      if (mineEventId) {
        // The store self-applies same-author NIP-09; the relay enforces author-only deletion.
        await createEvent({
          kind: KIND_DELETE,
          content: "",
          tags: [
            ["e", mineEventId],
            ["k", String(KIND_REACTION)],
            ...(groupId ? [["h", groupId]] : []),
          ],
          relay: relayUrl,
        });
      } else {
        const tags: string[][] = [
          ["e", target.id],
          ["p", target.pubkey],
          ["k", String(target.kind)],
          ...(groupId ? [["h", groupId]] : []),
          ...customEmojiReactionTags(content, emojiUrl),
        ];
        let sentId: string | undefined;
        try {
          await createEvent({
            kind: KIND_REACTION,
            content,
            tags,
            relay: relayUrl,
            onSigned: (event) => { sentId = event.id; },
          });
        } catch (error) {
          // Stored before it was sent: refused for good, it would show as a reaction nobody else has.
          if (sentId && isFinalRefusal(error)) {
            await (await eventStore).remove([{ ids: [sentId] }], { relay: relayUrl });
          }
          throw error;
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => {
      queryClient.invalidateQueries({ queryKey });
      if (isPublishQueuedError(error)) return;
      toast({
        title: t({ id: "useReactions.failed", defaultMessage: "Couldn't react" }),
        description: relayRejectionMessage(error),
        variant: "destructive",
      });
    },
  });

  const isDeleted = useGroupDeletes(relayUrl, groupId);
  const talliesById = useMemo(() => {
    const out = new Map<string, ReactionTally[]>();
    const map = reactionsQuery.data;
    if (!map) return out;
    for (const [targetId, reactions] of map) {
      out.set(targetId, tallyReactions(reactions.some(isDeleted) ? reactions.filter((e) => !isDeleted(e)) : reactions, user?.pubkey, mutedPubkeys));
    }
    return out;
  }, [reactionsQuery.data, user?.pubkey, mutedPubkeys, isDeleted]);

  // Stable closures/objects per id so unchanged rows keep React.memo; `mutate` churns, so read it
  // from a ref at click time.
  const reactRef = useRef(react.mutate);
  reactRef.current = react.mutate;
  const targetRef = useRef(opts?.targetOf);
  targetRef.current = opts?.targetOf;
  const reactCache = useRef(new Map<string, (input: ReactInput) => void>());
  const objCache = useRef(new Map<string, { tallies: ReactionTally[]; value: MessageReactions }>());

  const messagesKey = opts?.messagesKey ?? ["nip29", "messages", relayUrl, groupId];
  const reactionsFor = useCallback(
    (id: string): MessageReactions => {
      const tallies = talliesById.get(id) ?? EMPTY_TALLIES;
      const hit = objCache.current.get(id);
      if (hit && hit.tallies === tallies) return hit.value;
      let fn = reactCache.current.get(id);
      if (!fn) {
        fn = nip29ReactFn(queryClient, messagesKey, reactRef, targetRef, id);
        setCapped(reactCache.current, id, fn);
      }
      const value: MessageReactions = { tallies, react: fn };
      setCapped(objCache.current, id, { tallies, value });
      return value;
    },
    // messagesKey's parts are covered by relayUrl/groupId at every caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [talliesById, queryClient, relayUrl, groupId],
  );

  return { reactionsFor };
}

/**
 * A message's react fn, built OUTSIDE the hook: a closure made in a render shares
 * that render's context, so a cached one would pin everything the render held.
 * Resolves the target from the messages cache lazily, at click time.
 */
function nip29ReactFn(
  queryClient: QueryClient,
  messagesKey: readonly unknown[],
  reactRef: { readonly current: (input: { target: NostrRumor } & ReactInput) => void },
  targetRef: { readonly current: ((id: string) => NostrRumor | undefined) | undefined },
  id: string,
): (input: ReactInput) => void {
  return (input) => {
    const messages = queryClient.getQueryData<NostrRumor[]>(messagesKey) ?? [];
    const target = messages.find((m) => m.id === id) ?? targetRef.current?.(id);
    if (!target) return;
    reactRef.current({ target, ...input });
  };
}

function groupReactionsByTarget(reactions: NostrRumor[]): Map<string, NostrRumor[]> {
  const out = new Map<string, NostrRumor[]>();
  for (const r of reactions) {
    const target = r.tags.find(([n]) => n === "e")?.[1];
    if (!target) continue;
    const list = out.get(target);
    if (list) list.push(r);
    else out.set(target, [r]);
  }
  return out;
}

/** De-duped by id. */
function mergeReactions(
  old: Map<string, NostrRumor[]> | undefined,
  incoming: NostrRumor[],
): Map<string, NostrRumor[]> {
  const next = new Map<string, NostrRumor[]>();
  if (old) for (const [k, v] of old) next.set(k, [...v]);
  for (const r of incoming) {
    const target = r.tags.find(([n]) => n === "e")?.[1];
    if (!target) continue;
    const list = next.get(target);
    if (!list) {
      next.set(target, [r]);
    } else if (!list.some((e) => e.id === r.id)) {
      list.push(r);
    }
  }
  return next;
}
