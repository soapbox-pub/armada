/**
 * Collect the live writer key and this member's certificate for every restricted
 * Channel they may post in, or manage, but can't post in yet (CORD-03 §1, Vector
 * `collect_writers`): delivered on the Channel's access plane at its writer scope.
 */

import { useNostr } from "@nostrify/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { readAccessPlanes } from "@/concord/hooks/useChannelAccess";
import { useCoalescedRefetch } from "@/concord/hooks/useCoalescedRefetch";
import { useControlFold } from "@/concord/hooks/useControlPlane";
import { useGuestbook } from "@/concord/hooks/useGuestbook";
import { useNewlyOwed, useOwedReread } from "@/concord/hooks/useOwedReread";
import { accessPlane, parseDelivery, type ParsedDelivery } from "@/concord/lib/delivery";
import { hex32 } from "@/concord/lib/derive";
import type { OpenedEvent } from "@/concord/lib/stream";
import { rereadOnBackoff } from "@/concord/lib/quorum";
import type { Community } from "@/concord/lib/types";
import {
  adoptWriterDeliveries,
  canCommentIn,
  canPostIn,
  canReactIn,
  retryUndecryptedWriterKey,
  subscribeUndecryptedWriterKeys,
  subscribeWriterKeys,
  undecryptedWriterKeysSig,
  writerKeyUndecrypted,
  writerKeysReady,
  writerNeeds,
} from "@/concord/lib/writerKeys";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useStableCallback } from "@/hooks/useStableCallback";
import { logSync } from "@/lib/syncLog";

let warmedSig = 0;
const bumpOnWarm = (l: () => void) => {
  void writerKeysReady().then(() => {
    warmedSig++;
    l();
  });
  return subscribeWriterKeys(() => {
    warmedSig++;
    l();
  });
};

export function useWriterAccess(community: Community | undefined): void {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  // What is owed again once the held keys warm, and whenever one lands.
  useSyncExternalStore(bumpOnWarm, () => warmedSig);
  const me = user?.pubkey;

  const needs = community && folded?.rankedRoster && me
    ? [...(folded.writers?.keys() ?? [])].flatMap((id) => {
        const need = writerNeeds(folded, community.id, id, me);
        return need ? [{ id, need }] : [];
      }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    : [];
  const owed = needs.map((n) => n.id);
  const owedKey = owed.join(",");
  // What is owed, down to each piece of each epoch: a rotation re-owes a Channel under the
  // same id. Held keys warm after mount, which only shrinks this, so it moves on news alone.
  const writerSig = useNewlyOwed(
    community && folded && me
      ? needs.flatMap(({ id, need }) =>
          (["key", "cert", "certifier"] as const).filter((p) => need[p]).map((p) => `${id}:${need.epoch}:${need.pk}:${p}`),
        )
      : undefined,
  );

  // Adopts a batch of opened plane deliveries for what is owed now; read through a ref so the
  // query's per-page callback (built once per read) sees the latest fold.
  const adoptRef = useRef<(batch: ReadonlyArray<{ channelIdHex: string; opened: OpenedEvent }>, log: boolean) => Promise<void>>(async () => {});
  adoptRef.current = async (batch, log) => {
    const nip44 = user?.signer.nip44;
    if (!community || !folded || !me || !nip44 || batch.length === 0) return;
    const byChannel = new Map<string, ParsedDelivery[]>();
    for (const { channelIdHex, opened } of batch) {
      const d = parseDelivery(opened);
      if (!d) continue;
      const list = byChannel.get(channelIdHex);
      if (list) list.push(d);
      else byChannel.set(channelIdHex, [d]);
    }
    for (const { id: channelIdHex, need } of needs) {
      const deliveries = byChannel.get(channelIdHex) ?? [];
      if (!log && deliveries.length === 0) continue;
      const took = await adoptWriterDeliveries(deliveries, folded, community.id, channelIdHex, me, (pk, wrapped) => nip44.decrypt(pk, wrapped)).catch(() => false);
      // Only while the key itself is owed: a manager may lack the certifier for good.
      if (log && need.key) logSync("writers", `${community.idHex.slice(0, 8)} #${channelIdHex.slice(0, 8)}: writer key e${need.epoch} owed; ${deliveries.length} delivery(ies) read, ${took ? "took what was mine" : "none usable for me yet"}`);
    }
  };

  // Whether a Channel still owes anything, read at each page: held keys land mid-read.
  const wantedRef = useRef<(channelIdHex: string) => boolean>(() => true);
  wantedRef.current = (channelIdHex) => Boolean(community && folded && me && writerNeeds(folded, community.id, channelIdHex, me));

  // Not keyed on what is owed: a key landing would cancel the read under way for the rest, and
  // each restart cost the open room's key a round of setup. `wanted` drops what is no longer
  // owed mid-read; what newly is, `useOwedReread` and the interval read for.
  const query = useQuery({
    queryKey: ["concord", "writer-access", community?.idHex ?? null, community?.rootEpoch.toString() ?? null],
    enabled: Boolean(community && owed.length > 0),
    staleTime: 15_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      // Each page's deliveries are taken as they arrive: the key is usually on the first.
      readAccessPlanes(nostr, community!, owed, signal, {
        partial: true,
        me,
        onOpened: (batch) => adoptRef.current(batch, false),
        wanted: (channelIdHex) => wantedRef.current(channelIdHex),
      }).catch((err: unknown) => {
        logSync("writers", `${community!.idHex.slice(0, 8)}: reading owed writer keys failed: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }),
  });
  const refetch = useCoalescedRefetch(query.refetch);
  const planePks = useMemo(
    () => (community ? owed.map((id) => accessPlane(community, hex32(id)).pk) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [community?.idHex, community?.rootEpoch, owedKey],
  );
  // A writer key is delivered just after the change that owes it, often after this read.
  useOwedReread({
    owner: community && `writer:${community.idHex}`,
    relays: community?.relays ?? [],
    pks: planePks,
    pending: owed.length > 0,
    sig: writerSig,
    refetch,
    onMount: false,
  });
  // Owed once the inputs load: no window, as it may never be delivered, but the same
  // backoff Channel keys get, so a delivery whose live event was dropped isn't left a minute.
  const owedAtLoad = useRef<boolean | undefined>(undefined);
  if (owedAtLoad.current === undefined && writerSig !== undefined) owedAtLoad.current = owed.length > 0;
  // Only what was owed at load: anything owed after nothing was is the window's.
  else if (owedAtLoad.current && owed.length === 0) owedAtLoad.current = false;
  const backoff = owedAtLoad.current === true && owed.length > 0;
  useEffect(() => {
    if (!backoff) return;
    return rereadOnBackoff(refetch);
  }, [backoff, refetch]);

  useEffect(() => {
    if (query.data?.length) void adoptRef.current(query.data, true);
  }, [community?.idHex, folded, me, query.data, owedKey]);
}

/** Whether this member may post in the Channel now (Vector `can_post`), re-read as writer keys land. */
export function useCanPost(community: Community | undefined, channelIdHex: string | undefined): boolean {
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  const { history } = useGuestbook(folded?.rankedRoster ? community : undefined);
  useSyncExternalStore(bumpOnWarm, () => warmedSig);
  return canPostIn(folded, community?.id, channelIdHex, user?.pubkey, history);
}

/** Whether this member may comment in the Channel now, re-read as writer keys land. */
export function useCanComment(community: Community | undefined, channelIdHex: string | undefined): boolean {
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  const { history } = useGuestbook(folded?.rankedRoster ? community : undefined);
  useSyncExternalStore(bumpOnWarm, () => warmedSig);
  return canCommentIn(folded, community?.id, channelIdHex, user?.pubkey, history);
}

/** Whether this member's reactions can reach readers in the Channel now, re-read as writer keys land. */
export function useCanReact(community: Community | undefined, channelIdHex: string | undefined): boolean {
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  const { history } = useGuestbook(folded?.rankedRoster ? community : undefined);
  useSyncExternalStore(bumpOnWarm, () => warmedSig);
  return canReactIn(folded, community?.id, channelIdHex, user?.pubkey, history);
}

/**
 * Whether this member's writer key for the Channel arrived but the signer gave no
 * plaintext for it, and a retry that asks the signer again from the click.
 */
export function useUndecryptedWriterKey(community: Community | undefined, channelIdHex: string | undefined): {
  undecrypted: boolean;
  retrying: boolean;
  retry: () => Promise<boolean>;
} {
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  useSyncExternalStore(subscribeUndecryptedWriterKeys, undecryptedWriterKeysSig);
  const [retrying, setRetrying] = useState(false);
  const undecrypted = Boolean(community && channelIdHex && writerKeyUndecrypted(folded, community.idHex, channelIdHex));
  const retry = useStableCallback(async () => {
    const nip44 = user?.signer.nip44;
    if (!community || !channelIdHex || !folded || !user || !nip44) return false;
    setRetrying(true);
    try {
      return await retryUndecryptedWriterKey(folded, community.id, channelIdHex, user.pubkey, (pk, wrapped) => nip44.decrypt(pk, wrapped));
    } catch {
      return false;
    } finally {
      setRetrying(false);
    }
  });
  return { undecrypted, retrying, retry };
}
