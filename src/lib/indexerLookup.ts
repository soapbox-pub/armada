import { anonymousRelays } from "@/lib/anonymousRelays";
import { queryExplicitRelaysWithStatus, type ExplicitRelayQueryResult } from "@/lib/nip65";
import { RELAY_LIST_DISCOVERY_RELAYS } from "@/lib/platform";

import type { NostrFilter } from "@nostrify/nostrify";

/** Once one indexer has answered, how long the others get: one dead host must not hold a send. */
const INDEXER_GRACE_MS = 1500;

export type IndexerQuery = (filters: NostrFilter[], signal: AbortSignal) => Promise<ExplicitRelayQueryResult>;

/**
 * Ask the public indexers about someone whose events aren't on our relays, over connections
 * that answer no NIP-42 challenge: they learn this address looked someone up, not who did.
 * Only for people the user is talking to, never a community's roster.
 */
export const queryIndexers: IndexerQuery = async (filters, signal) => {
  if (RELAY_LIST_DISCOVERY_RELAYS.length === 0) return { events: [], answered: [], failed: [] };
  const relays = anonymousRelays();
  try {
    return await queryExplicitRelaysWithStatus(relays, RELAY_LIST_DISCOVERY_RELAYS, filters, signal, {
      graceMs: INDEXER_GRACE_MS,
    });
  } finally {
    void relays.close();
  }
};
