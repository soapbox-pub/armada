/**
 * Where a CORD invite reaches a member (CORD-05 §6): their kind-10050 DM relays,
 * else NIP-65 read relays, else the STOCK set every CORD client ships. Send and
 * scan share this resolution so both sides meet. The stock set is fallback-only:
 * a curated private inbox is never also fanned out to public relays.
 */

import { KIND_DM_RELAYS, parseDmRelays, readPeerInboxAnonymously } from "@/hooks/useDmRelayList";
import { capRelays } from "@/concord/lib/types";
import { anonymousRelays } from "@/lib/anonymousRelays";
import { queryIndexers } from "@/lib/indexerLookup";
import { newestRelayList, parseRelayList, uniqueRelayUrls } from "@/lib/nip65";
import { RESCUE_RELAYS } from "@/lib/platform";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

const KIND_RELAY_LIST = 10002;

/** The minimum of a Nostr client this module needs: a pooled query. */
interface NostrQuery {
  query(filters: NostrFilter[], opts?: { signal?: AbortSignal }): Promise<NostrEvent[]>;
}

/**
 * A member's inbox relays (10050, else NIP-65 read). `[]` = confirmed none
 * (use the stock floor); `null` = lookup failed. Distinct on purpose: treating a
 * failure as "no list" would misdeliver invites and leak `#p` REQs to stock relays.
 */
export async function recipientInboxRelays(nostr: NostrQuery, recipient: string): Promise<string[] | null> {
  const events = await nostr
    .query(inboxFilters(recipient), { signal: AbortSignal.timeout(LOOKUP_MS) })
    .catch(() => null);
  return events && inboxOf(events);
}

/** Each lookup step's budget. */
const LOOKUP_MS = 6000;

/** Most of someone's own relays read for their kind 10050: they choose the list's length. */
const MAX_OUTBOX_READS = 4;

const inboxFilters = (recipient: string): NostrFilter[] =>
  [{ kinds: [KIND_DM_RELAYS, KIND_RELAY_LIST], authors: [recipient], limit: 4 }];

/**
 * {@link recipientInboxRelays} for someone the user picked to invite, who may be from another
 * app with nothing on our relays: the public indexers are asked too, then the relays the
 * person writes to, over connections that answer no NIP-42 challenge. Never for members
 * served in bulk: the indexers would learn who is in the Community together.
 */
export async function inviteeInboxRelays(nostr: NostrQuery, recipient: string): Promise<string[] | null> {
  const filters = inboxFilters(recipient);
  const [ours, indexed] = await Promise.all([
    nostr.query(filters, { signal: AbortSignal.timeout(LOOKUP_MS) }).catch(() => null),
    queryIndexers(filters, AbortSignal.timeout(LOOKUP_MS)).catch(() => undefined),
  ]);
  const events = [...(ours ?? []), ...(indexed?.events ?? [])].filter((e) => e.pubkey === recipient);
  if (ours === null && events.length === 0) return null;
  if (events.some((e) => e.kind === KIND_DM_RELAYS)) return inboxOf(events);

  const relayList = newestRelayList(events);
  const outbox = relayList
    ? uniqueRelayUrls(parseRelayList(relayList).filter((r) => r.write).map((r) => r.url)).slice(0, MAX_OUTBOX_READS)
    : [];
  if (outbox.length > 0) {
    const anonymous = anonymousRelays();
    try {
      const { relays } = await readPeerInboxAnonymously(
        anonymous,
        recipient,
        { relays: [], confirmed: true, unasked: outbox },
        AbortSignal.timeout(LOOKUP_MS),
      );
      if (relays.length > 0) return capRelays(relays);
    } catch {
      // Their read relays, below.
    } finally {
      void anonymous.close();
    }
  }
  return inboxOf(events);
}

function inboxOf(events: readonly NostrEvent[]): string[] {
  const latestOf = (kind: number) =>
    events.filter((e) => e.kind === kind).sort((a, b) => b.created_at - a.created_at)[0];

  const dm = parseDmRelays(latestOf(KIND_DM_RELAYS));
  if (dm.length > 0) return capRelays(dm);

  // NIP-65 read relays: tags with no marker are read+write.
  const nip65 = latestOf(KIND_RELAY_LIST);
  const reads: string[] = [];
  for (const [name, url, marker] of nip65?.tags ?? []) {
    if (name !== "r" || marker === "write" || !url) continue;
    reads.push(url);
  }
  return capRelays(reads);
}

/**
 * Relays an invite is delivered to / scanned on: the published inbox, else the
 * stock set. Callers must handle a `null` inbox first. Returns a fresh array.
 */
export function inviteDeliveryRelays(inboxRelays: string[]): string[] {
  return inboxRelays.length > 0 ? [...inboxRelays] : [...RESCUE_RELAYS];
}
