import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import { useStableCallback } from "@/hooks/useStableCallback";
import type { RoomAccess } from "@/lib/voiceRejoin";

/**
 * Mints a call's access again, for a rejoin whose token the server refuses (voiceRejoin.ts),
 * and keeps it as the call's: the identity it names is read from the query.
 *
 * Not a refetch, which on failing would leave the query in error, and the call reads that as
 * having no voice server. The rejoin tries again by itself.
 */
export function useRenewAccess<T extends RoomAccess>(
  queryKey: QueryKey,
  mint: (held: T) => Promise<T>,
): () => Promise<T> {
  const queryClient = useQueryClient();
  return useStableCallback(async () => {
    const held = queryClient.getQueryData<T>(queryKey);
    if (!held) throw new Error("voice: no access to renew");
    const next = await mint(held);
    // Not put back for a call left meanwhile.
    queryClient.setQueryData<T>(queryKey, (current) => current && next);
    return next;
  });
}
