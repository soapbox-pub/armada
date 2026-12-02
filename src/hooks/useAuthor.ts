import { useNostr } from '@nostrify/react';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect } from 'react';

import { MutedPubkeysContext } from '@/contexts/MutedPubkeysContext';
import { useEventStore } from '@/hooks/useEventStore';
import { authorQueryKey, parseAuthorEvent, type AuthorResult } from '@/lib/authorCache';
import { isUserBannedNow } from '@/lib/bannedUsers';
import { useIsUserBanned } from '@/lib/blocklistStore';
import { markProfileSettled } from '@/lib/profileLoading';
import { demandProfiles, hasProfileStamp } from '@/sync/profileSync';

type EventStore = ReturnType<typeof useEventStore>;
type Store = Awaited<EventStore>;
type StoredProfile = Awaited<ReturnType<Store['query']>>[number];

interface ProfileReads {
  waiting: Map<string, Array<{ resolve: (ev: StoredProfile | undefined) => void; reject: (err: unknown) => void }>>;
}

/** Kind-0 reads asked for within one task, per store; emptied as each is flushed. */
const profileReads = new Map<Store, ProfileReads>();

/**
 * A pubkey's stored kind 0. A screen of avatars mounting together is one store
 * query rather than one each, so a reload's names aren't queued behind each
 * other on a busy store.
 */
function readStoredProfile(store: Store, pubkey: string): Promise<StoredProfile | undefined> {
  return new Promise((resolve, reject) => {
    let batch = profileReads.get(store);
    if (!batch) {
      const fresh: ProfileReads = { waiting: new Map() };
      profileReads.set(store, (batch = fresh));
      setTimeout(() => {
        profileReads.delete(store);
        const authors = [...fresh.waiting.keys()];
        store.query([{ kinds: [0], authors }]).then(
          (events) => {
            const newest = new Map<string, StoredProfile>();
            for (const ev of events) {
              const prev = newest.get(ev.pubkey);
              if (!prev || ev.created_at > prev.created_at) newest.set(ev.pubkey, ev);
            }
            for (const [pk, waiters] of fresh.waiting) for (const w of waiters) w.resolve(newest.get(pk));
          },
          (err) => {
            for (const waiters of fresh.waiting.values()) for (const w of waiters) w.reject(err);
          },
        );
      }, 0);
    }
    const waiters = batch.waiting.get(pubkey);
    if (waiters) waiters.push({ resolve, reject });
    else batch.waiting.set(pubkey, [{ resolve, reject }]);
  });
}

/**
 * Shared query options for a pubkey's kind-0 (`['author', pubkey]`). STORE-FIRST:
 * reads ArmadaDB only; the network side is the `profiles` sync topic
 * (`src/sync/profileSync.ts`), which pushes updates via `seedAuthorCache` — hence
 * no polling.
 */
export function authorQueryOptions(
  queryClient: QueryClient,
  eventStore: EventStore,
  pubkey: string | undefined,
) {
  return {
    queryKey: authorQueryKey(pubkey ?? ''),
    queryFn: async (): Promise<AuthorResult> => {
      if (!pubkey || isUserBannedNow(pubkey)) {
        return {};
      }

      const store = await eventStore;
      const cached = await readStoredProfile(store, pubkey);

      // Never downgrade: sync may have seeded a fresher profile meanwhile.
      const existing = queryClient.getQueryData<AuthorResult>(authorQueryKey(pubkey));
      if (existing?.event && (!cached || existing.event.created_at >= cached.created_at)) {
        return existing;
      }
      // A found profile settles when profileSync seeds it, after its data is in the cache.
      if (!cached && await hasProfileStamp(pubkey)) markProfileSettled(pubkey);
      return cached ? parseAuthorEvent(cached) : {};
    },
    enabled: !!pubkey,
    // Updates are pushed via `seedAuthorCache`; invalidation still forces a re-read.
    staleTime: Infinity,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  };
}

/** A banned user's profile: nothing, whatever was cached before the ban. */
const BANNED: AuthorResult = {};
const asBanned = (): AuthorResult => BANNED;

/** A blocked user's profile without its images: their picture and banner are theirs to choose. */
function asBlocked(data: AuthorResult): AuthorResult {
  const metadata = data.metadata;
  if (!metadata?.picture && !metadata?.banner && !data.imeta) return data;
  const stripped = metadata && { ...metadata };
  delete stripped?.picture;
  delete stripped?.banner;
  return { ...data, metadata: stripped, imeta: undefined };
}

export function useAuthor(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const eventStore = useEventStore();
  const banned = useIsUserBanned()(pubkey);
  const blocked = useContext(MutedPubkeysContext).mutedPubkeys.has(pubkey ?? '');

  // Declare demand to the profile sync topic for the life of the mount.
  useEffect(() => {
    if (!pubkey) return;
    return demandProfiles([pubkey], { nostr, queryClient });
  }, [pubkey, nostr, queryClient]);

  return useQuery<AuthorResult>({
    ...authorQueryOptions(queryClient, eventStore, pubkey),
    select: banned ? asBanned : blocked ? asBlocked : undefined,
  });
}
