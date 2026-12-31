import { nip19 } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";

import {
  GIT_REPOSITORY_ANNOUNCEMENT_KIND,
  parseGitRepositoryAddress,
  parseGitRepositoryAnnouncement,
  type GitRepositoryAddress,
  type GitRepositoryAnnouncement,
} from "@/lib/gitActivity";
import { t } from "@/i18n";
import { parseNip05Address } from "@/lib/nip05Address";
import { lookupNip05 } from "@/lib/nip05Lookup";
import { isNostrId } from "@/lib/nostrId";
import { GIT_ANNOUNCEMENT_DISCOVERY_RELAY, normalizeRelayUrl } from "@/lib/platform";

export type GitRepositoryResolution = {
  address: GitRepositoryAddress;
  relayHints: string[];
};

export type ResolvedGitRepository = GitRepositoryResolution & {
  announcement: GitRepositoryAnnouncement;
};

type NostrClient = {
  group(urls: string[]): {
    req(
      filters: { kinds: number[]; authors: string[]; "#d": string[] }[],
      options: { signal: AbortSignal; eoseTimeout: number },
    ): AsyncIterable<readonly unknown[]>;
  };
};

/** Resolve user input to a canonical repository coordinate. A NIP-05 owner is looked up at its domain (`lookupNip05`). */
export async function resolveGitRepositoryInput(input: string): Promise<GitRepositoryResolution> {
  const value = input.trim();
  if (!value) throw new Error(t({ id: "gitRepositoryResolver.enterAddress", defaultMessage: "Enter a repository address." }));

  try {
    const decoded = nip19.decode(value);
    if (decoded.type !== "naddr") throw new Error(t({ id: "gitRepositoryResolver.unsupportedKind", defaultMessage: "Unsupported Nostr address kind." }));
    const data = decoded.data;
    if (data.kind !== GIT_REPOSITORY_ANNOUNCEMENT_KIND) throw new Error(t({ id: "gitRepositoryResolver.onlyRepositoryKind", defaultMessage: "Only kind-30617 repository addresses are supported." }));
    const address = parseGitRepositoryAddress(`${data.kind}:${data.pubkey}:${data.identifier}`);
    if (!address) throw new Error(t({ id: "gitRepositoryResolver.invalidAddress", defaultMessage: "Repository address has an invalid owner or identifier." }));
    return { address, relayHints: normalizedRelays(data.relays ?? []) };
  } catch (error) {
    // An actual naddr decoding/validation error should not be treated as a URI.
    if (value.toLowerCase().startsWith("naddr1")) {
      throw error instanceof Error ? error : new Error(t({ id: "gitRepositoryResolver.invalidRepositoryAddress", defaultMessage: "Invalid repository address." }));
    }
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(t({ id: "gitRepositoryResolver.enterNaddrOrUri", defaultMessage: "Enter an naddr or nostr:// repository address." }));
  }
  if (url.protocol !== "nostr:") throw new Error(t({ id: "gitRepositoryResolver.enterNaddrOrUri", defaultMessage: "Enter an naddr or nostr:// repository address." }));
  // `username` is the NIP-05 local part in nostr://alice@example.com/repo.
  if (url.password || url.port || url.search || url.hash) throw new Error(t({ id: "gitRepositoryResolver.invalidUri", defaultMessage: "Invalid nostr:// repository address." }));

  // NIP-34 remote: `nostr://<owner>[/<relay>]/<identifier>` (ngit's .git/config form).
  // The identifier is the LAST segment; a relay hint is a preference, not a requirement.
  let segments: string[];
  try {
    segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new Error(t({ id: "gitRepositoryResolver.identifierInvalid", defaultMessage: "Repository identifier is invalid." }));
  }
  if (segments.length < 1 || segments.length > 2) {
    throw new Error(t({ id: "gitRepositoryResolver.identifierRequired", defaultMessage: "Repository identifier is required." }));
  }
  const identifier = segments[segments.length - 1];
  const hintedRelays = segments.length === 2 ? [`wss://${segments[0]}`] : [];
  if (!identifier) throw new Error(t({ id: "gitRepositoryResolver.identifierRequired", defaultMessage: "Repository identifier is required." }));

  let owner: string;
  if (url.hostname.toLowerCase().startsWith("npub1")) {
    try {
      const decoded = nip19.decode(url.hostname);
      if (decoded.type !== "npub" || !isNostrId(decoded.data)) throw new Error();
      owner = decoded.data;
    } catch {
      throw new Error(t({ id: "gitRepositoryResolver.ownerNotNpub", defaultMessage: "Repository owner is not a valid npub." }));
    }
  } else {
    // URL puts NIP-05's local part in `username`. A bare domain is its root name:
    // ngit reads it so, and GitWorkshop copies `_@domain` that way.
    let name: string;
    try {
      name = decodeURIComponent(url.username);
    } catch {
      throw new Error(t({ id: "gitRepositoryResolver.ownerNotNip05", defaultMessage: "Repository owner is not a valid NIP-05 address." }));
    }
    const nip05 = parseNip05Address(name ? `${name}@${url.hostname}` : url.hostname);
    if (!nip05) throw new Error(t({ id: "gitRepositoryResolver.ownerRequired", defaultMessage: "Repository owner must be an npub or verified NIP-05 address." }));
    const lookup = await lookupNip05(nip05);
    if (lookup.status !== "found") throw new Error(t({ id: "gitRepositoryResolver.ownerUnverified", defaultMessage: "Couldn't verify that NIP-05 repository owner." }));
    owner = lookup.pubkey;
  }

  const address = parseGitRepositoryAddress(`${GIT_REPOSITORY_ANNOUNCEMENT_KIND}:${owner}:${identifier}`);
  if (!address) throw new Error(t({ id: "gitRepositoryResolver.invalidAddress", defaultMessage: "Repository address has an invalid owner or identifier." }));
  return { address, relayHints: hintedRelays };
}

/** Fetch the newest exact announcement, preferring any relay hints supplied by the input. */
export async function resolveGitRepositoryAnnouncement(
  nostr: NostrClient,
  input: string,
  signal?: AbortSignal,
): Promise<ResolvedGitRepository> {
  const resolved = await resolveGitRepositoryInput(input);
  return fetchGitRepositoryAnnouncement(nostr, resolved, signal);
}

/** Fetch an already-canonical repository coordinate using its persisted hints. */
export async function fetchGitRepositoryAnnouncement(
  nostr: NostrClient,
  resolved: GitRepositoryResolution,
  signal?: AbortSignal,
): Promise<ResolvedGitRepository> {
  const primary = normalizedRelays(resolved.relayHints);
  const discovery = !GIT_ANNOUNCEMENT_DISCOVERY_RELAY || primary.includes(GIT_ANNOUNCEMENT_DISCOVERY_RELAY)
    ? []
    : [GIT_ANNOUNCEMENT_DISCOVERY_RELAY];
  let newest: GitRepositoryAnnouncement | undefined;

  const collect = async (relays: string[]) => {
    if (!relays.length) return;
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
    try {
      for await (const message of nostr.group(relays.slice(0, 10)).req(
        [{ kinds: [GIT_REPOSITORY_ANNOUNCEMENT_KIND], authors: [resolved.address.owner], "#d": [resolved.address.identifier] }],
        { signal: requestSignal, eoseTimeout: 4000 },
      )) {
        if (message[0] === "EOSE" || message[0] === "CLOSED") break;
        if (message[0] !== "EVENT") continue;
        const announcement = parseGitRepositoryAnnouncement(message[2] as NostrEvent);
        if (!announcement || announcement.address.coordinate !== resolved.address.coordinate) continue;
        if (!newest || announcement.createdAt > newest.createdAt) newest = announcement;
      }
    } catch {
      // Relay failures are expected during discovery; retain valid responses.
    }
  };

  await collect(primary);
  await collect(discovery);
  if (!newest) throw new Error(t({ id: "gitRepositoryResolver.notFound", defaultMessage: "Repository announcement not found." }));
  if (!newest.relays.length) throw new Error(t({ id: "gitRepositoryResolver.noRelays", defaultMessage: "Repository announcement has no usable activity relays." }));
  return { ...resolved, announcement: newest, relayHints: normalizedRelays([...newest.relays, ...resolved.relayHints]) };
}

function normalizedRelays(relays: readonly string[]): string[] {
  return [...new Set(relays
    .filter((relay) => /^wss?:\/\//i.test(relay.trim()))
    .map(normalizeRelayUrl)
    .filter((relay): relay is string => Boolean(relay)))];
}
