import { useNostr } from "@nostrify/react";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { publicRelayHints, useAddrEvent } from "@/hooks/useEvent";
import {
  GIT_REPOSITORY_ANNOUNCEMENT_KIND,
  GIT_STATUS_KINDS,
  parseGitRepositoryAddress,
  parseGitRepositoryAnnouncement,
  parseGitStatusEvent,
  type GitRepositoryAddress,
  type GitStatusEvent,
} from "@/lib/gitActivity";
import { VerifiedRelay } from "@/lib/verifiedRelay";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { NostrRumor } from "@/lib/nostrRumor";

/** Relays outside the pool asked at most, each without AUTH (a lookup must not identify the viewer). */
const MAX_EXTRA_RELAYS = 3;

/** The repositories a NIP-34 event names in its `a` tags, with their relay hints. */
export function gitEventRepositories(event: NostrRumor): GitRepositoryAddress[] {
  const out: GitRepositoryAddress[] = [];
  for (const [name, coordinate, relayHint] of event.tags) {
    if (name !== "a") continue;
    const address = parseGitRepositoryAddress(coordinate);
    if (address && !out.some((a) => a.coordinate === address.coordinate)) {
      out.push(relayHint ? { ...address, relayHint } : address);
    }
  }
  return out;
}

async function queryAll(url: string, filter: NostrFilter[], signal: AbortSignal): Promise<NostrEvent[]> {
  const relay = new VerifiedRelay(url);
  try {
    return await relay.query(filter, { signal });
  } catch {
    return [];
  } finally {
    void relay.close().catch(() => undefined);
  }
}

/**
 * The newest status (NIP-34 kinds 1630–1633) of an issue, PR or root patch,
 * from its author, the repository's owner or a maintainer the announcement
 * lists; anyone else's status is ignored. Undefined while none is known.
 */
export function useGitEventStatus(root: NostrRumor | undefined): GitStatusEvent | undefined {
  const { nostr } = useNostr();
  const repository = useMemo(() => (root ? gitEventRepositories(root)[0] : undefined), [root]);
  const addr = useMemo(
    () => repository ? { kind: GIT_REPOSITORY_ANNOUNCEMENT_KIND, pubkey: repository.owner, identifier: repository.identifier } : undefined,
    [repository],
  );
  const addrHints = useMemo(() => publicRelayHints(repository?.relayHint ? [repository.relayHint] : []), [repository]);
  const { data: announcementEvent, isLoading: announcementLoading } = useAddrEvent(addr, addrHints);
  const announcement = useMemo(
    () => (announcementEvent ? parseGitRepositoryAnnouncement(announcementEvent) : undefined),
    [announcementEvent],
  );
  const relays = useMemo(
    () => publicRelayHints([...(announcement?.relays ?? []), ...(repository?.relayHint ? [repository.relayHint] : [])]),
    [announcement, repository],
  );

  const { data } = useQuery({
    queryKey: ["git-event-status", root?.id ?? "", relays],
    enabled: !!root && !announcementLoading,
    staleTime: 60 * 1000,
    queryFn: async ({ signal }) => {
      if (!root) return null;
      const filter: NostrFilter[] = [{ kinds: [...GIT_STATUS_KINDS], "#e": [root.id], limit: 50 }];
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
      const pooled = relays.filter((url) => nostr.relays.has(url));
      const extra = relays.filter((url) => !nostr.relays.has(url)).slice(0, MAX_EXTRA_RELAYS);
      const results = await Promise.all([
        nostr.query(filter, { signal: timeout }).catch(() => []),
        pooled.length ? nostr.group(pooled).query(filter, { signal: timeout }).catch(() => []) : [],
        ...extra.map((url) => queryAll(url, filter, timeout)),
      ]);

      const trusted = new Set([root.pubkey, ...(repository ? [repository.owner] : []), ...(announcement?.maintainers ?? [])]);
      let newest: GitStatusEvent | undefined;
      for (const event of results.flat()) {
        const status = parseGitStatusEvent(event);
        if (!status || status.ticketId !== root.id || !trusted.has(status.author)) continue;
        if (!newest || status.createdAt > newest.createdAt) newest = status;
      }
      return newest ?? null;
    },
  });
  return data ?? undefined;
}
