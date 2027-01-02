import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDm17Conversations } from "@/hooks/useDm17";
import { KIND_DM, useDMConversations } from "@/hooks/useDirectMessages";
import { useEventStore } from "@/hooks/useEventStore";
import { useKnownDmPeers } from "@/hooks/useKnownDmPeers";
import { useMutedWordFilter } from "@/hooks/useMutedWords";
import { useUnreadBehindMuted } from "@/hooks/useUnreadBehindMuted";
import { mutedWordFilterId, type MutedWordFilter } from "@/lib/mutedWords";
import { dmReadKey, useReadStampsSig, useReadStateActions } from "@/hooks/useReadState";
import { countUnreadDm17Messages } from "@/lib/nip17/dm17Store";
import { dmAt } from "@/lib/nip17/protocol";
import { isUnreadAt, readCeiling } from "@/lib/readStateSync";
import {
  buildDmSwitcherEntries,
  type Dm17SwitcherSource,
  type LegacyDmSwitcherSource,
} from "@/lib/switcher";

export interface DmActivityItem {
  /** Canonical participant-set key (a pubkey for 1:1, comma-joined for a group). */
  key: string;
  /** Everyone except the viewer (`[self]` for Note to Self). */
  peers: string[];
  route: string;
  createdAt: number;
  eventId: string;
  author: string;
  /** Exact incoming count when loaded (one-message floor meanwhile). */
  unreadCount: number;
  unread: boolean;
}

export interface DmActivityLegacySource extends LegacyDmSwitcherSource {
  latest: LegacyDmSwitcherSource["latest"] & { pubkey: string };
}

export interface DmActivityNip17Source extends Dm17SwitcherSource {
  latest: Dm17SwitcherSource["latest"] & { author: string; content?: string };
}

/**
 * Identity/order comes from `buildDmSwitcherEntries` (same as the quick switcher).
 * Legacy wins an exact timestamp tie.
 */
export function buildDmActivityItems(
  legacy: readonly DmActivityLegacySource[],
  nip17: readonly DmActivityNip17Source[],
  opts: {
    self: string;
    isKnown: (peer: string, mine: boolean) => boolean;
    getLastRead: (key: string) => number;
    unreadCounts?: Readonly<Record<string, number>>;
    /** A NIP-17 head it matches isn't itself unread (kind 4's is ciphertext here). */
    mutedWord?: MutedWordFilter | null;
    /** Whether a conversation with such a head has an unread message before it. */
    unreadBehindMuted?: (conversation: string) => boolean;
  },
): DmActivityItem[] {
  const entries = buildDmSwitcherEntries(legacy, nip17, {
    isKnown: opts.isKnown,
  });
  const legacyByKey = new Map(legacy.map((row) => [row.peer, row]));
  const nip17ByKey = new Map(nip17.map((row) => [row.key, row]));

  return entries.flatMap((entry) => {
    const old = legacyByKey.get(entry.key);
    const modern = nip17ByKey.get(entry.key);
    const modernWins = Boolean(
      modern && (!old || dmAt(modern.latest) > old.latest.created_at),
    );
    const createdAt = modernWins ? dmAt(modern!.latest) : old?.latest.created_at;
    const eventId = modernWins ? modern!.latest.rumorId : old?.latest.id;
    const author = modernWins ? modern!.latest.author : old?.latest.pubkey;
    if (!createdAt || !eventId || !author) return [];
    const mutedHead = modernWins && modern!.latest.content !== undefined
      && !!opts.mutedWord?.({ pubkey: author, content: modern!.latest.content });
    const lastRead = opts.getLastRead(dmReadKey(entry.key));
    const latestUnread = author !== opts.self && isUnreadAt(createdAt, lastRead) && (
      !mutedHead
      || !!opts.unreadBehindMuted?.(entry.key)
      || (!!old && old.latest.pubkey !== opts.self && isUnreadAt(old.latest.created_at, lastRead))
    );
    // An incoming head proves at least one unread while the count loads.
    const unreadCount = latestUnread
      ? Math.max(1, opts.unreadCounts?.[entry.key] ?? 1)
      : 0;

    return [{
      key: entry.key,
      peers: entry.peers,
      route: entry.route,
      createdAt,
      eventId,
      author,
      unreadCount,
      unread: unreadCount > 0,
    }];
  });
}

/**
 * Known DM conversations for the recent rail. Never decrypts previews or opens the
 * NIP-17 consent flow.
 */
export function useDmActivity(): {
  items: DmActivityItem[];
  isLoading: boolean;
} {
  const { user } = useCurrentUser();
  const { getLastRead } = useReadStateActions();
  const eventStore = useEventStore();
  const { isKnown, displayLoading: trustLoading } = useKnownDmPeers();
  const mutedWord = useMutedWordFilter();
  const legacy = useDMConversations();
  const modern = useDm17Conversations();
  const unreadBehindMuted = useUnreadBehindMuted(modern.conversations, mutedWord);
  const readKeys = useMemo(
    () => [...legacy.conversations.map((c) => dmReadKey(c.peer)), ...modern.conversations.map((c) => dmReadKey(c.key))],
    [legacy.conversations, modern.conversations],
  );
  const readSig = useReadStampsSig(readKeys);

  const heads = useMemo(() => {
    void readSig;
    if (!user || trustLoading) return [];
    return buildDmActivityItems(
      legacy.conversations,
      modern.conversations,
      { self: user.pubkey, isKnown, getLastRead, mutedWord, unreadBehindMuted },
    );
  }, [
    user,
    trustLoading,
    legacy.conversations,
    modern.conversations,
    isKnown,
    getLastRead,
    readSig,
    mutedWord,
    unreadBehindMuted,
  ]);

  // Keyed by each unread head and read stamp so re-renders do no database work.
  const unreadSignature = heads
    .filter((item) => item.unread)
    .map((item) => `${item.key}:${item.eventId}:${getLastRead(dmReadKey(item.key))}`)
    .join("|");
  const counts = useQuery<Record<string, number>>({
    queryKey: ["dm", "activity-unread-counts", user?.pubkey, mutedWordFilterId(mutedWord), unreadSignature],
    enabled: Boolean(user && unreadSignature),
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const self = user!.pubkey;
      const legacyStore = await eventStore;
      const rows = await Promise.all(heads.filter((item) => item.unread).map(async (item) => {
        const lastRead = getLastRead(dmReadKey(item.key));
        const legacyCount = item.peers.length === 1 && item.peers[0] !== self
          ? legacyStore.count([{
              kinds: [KIND_DM],
              authors: [item.peers[0]],
              "#p": [self],
              since: Math.max(0, Math.floor(lastRead) + 1),
              until: readCeiling(),
            }], { signal }).then((result) => result.count).catch(() => 0)
          : Promise.resolve(0);
        const modernCount = countUnreadDm17Messages(
          self,
          item.peers,
          lastRead,
          { signal, muted: mutedWord },
        ).catch(() => 0);
        const [oldCount, newCount] = await Promise.all([legacyCount, modernCount]);
        return [item.key, oldCount + newCount] as const;
      }));
      return Object.fromEntries(rows);
    },
  });

  const items = useMemo(() => {
    if (!counts.data) return heads;
    return heads.map((item) => {
      if (!item.unread) return item;
      const unreadCount = Math.max(1, counts.data[item.key] ?? 1);
      return { ...item, unreadCount, unread: unreadCount > 0 };
    });
  }, [heads, counts.data]);

  return {
    items,
    isLoading: legacy.isLoading || modern.isLoading || trustLoading,
  };
}
