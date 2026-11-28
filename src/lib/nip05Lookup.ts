import { desktop } from "@/lib/desktop";
import { isNostrId, type HexId } from "@/lib/nostrId";
import { isLocalNetworkUrl } from "@/lib/sanitizeUrl";

import type { Nip05Address } from "@/lib/nip05Address";

/**
 * What a domain's `/.well-known/nostr.json` said about a name. `unreachable` is a
 * lookup that got no answer at all — offline, or (on the web) a host sending no
 * CORS headers — which is not the domain denying the name.
 */
export type Nip05Lookup =
  | { status: "found"; pubkey: HexId }
  | { status: "absent" }
  | { status: "unreachable" };

/** Throws when no HTTP answer arrived; `json` is undefined when the body isn't JSON. */
export type Nip05Fetcher = (url: string) => Promise<{ status: number; json: unknown }>;

const TIMEOUT_MS = 10_000;

/** The pubkey `json.names` lists for `name`. Names are case-insensitive (NIP-05), keys lowercase. */
export function nip05Pubkey(json: unknown, name: string): HexId | undefined {
  if (!json || typeof json !== "object") return undefined;
  const names = (json as { names?: unknown }).names;
  if (!names || typeof names !== "object") return undefined;
  const map = names as Record<string, unknown>;
  const lower = name.toLowerCase();
  const value = Object.hasOwn(map, lower) ? map[lower] : Object.hasOwn(map, name) ? map[name] : undefined;
  if (typeof value !== "string") return undefined;
  const pubkey = value.trim().toLowerCase();
  return isNostrId(pubkey) ? pubkey : undefined;
}

export async function lookupNip05(address: Nip05Address, fetcher: Nip05Fetcher = defaultFetcher): Promise<Nip05Lookup> {
  // A loopback/private domain is never fetched, as for sender-named media.
  if (isLocalNetworkUrl(`https://${address.domain}/`)) return { status: "absent" };
  const url = `https://${address.domain}/.well-known/nostr.json?name=${encodeURIComponent(address.name.toLowerCase())}`;
  let res: Awaited<ReturnType<Nip05Fetcher>>;
  try {
    res = await fetcher(url);
  } catch {
    return { status: "unreachable" };
  }
  // Redirects are not followed (NIP-05), so one lands here as a non-200.
  if (res.status !== 200) return { status: "absent" };
  const pubkey = nip05Pubkey(res.json, address.name);
  return pubkey ? { status: "found", pubkey } : { status: "absent" };
}

/**
 * Native fetches go through CapacitorHttp and the desktop shell's main process, which a
 * host's missing CORS headers can't block. Only the plain web build is subject to them.
 */
const defaultFetcher: Nip05Fetcher = async (url) => {
  const { Capacitor, CapacitorHttp } = await import("@capacitor/core");
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url,
      disableRedirects: true,
      connectTimeout: TIMEOUT_MS,
      readTimeout: TIMEOUT_MS,
    });
    return { status: res.status, json: parseBody(res.data) };
  }
  const shell = desktop()?.fetchNip05;
  if (shell) {
    const res = await shell(url);
    if (!res) throw new Error("no answer");
    return { status: res.status, json: res.status === 200 ? parseBody(res.body ?? "") : undefined };
  }
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status !== 200) return { status: res.status, json: undefined };
  return { status: 200, json: parseBody(await res.text()) };
};

function parseBody(data: unknown): unknown {
  if (typeof data !== "string") return data;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}
