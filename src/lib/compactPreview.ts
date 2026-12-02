import { displayHost } from "@/lib/sanitizeUrl";

const URL_RE = /\bhttps?:\/\/[^\s<>"']+/gi;
const NOSTR_RE = /\b(?:nostr:)?(npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]{20,}\b/gi;

/**
 * A one-line preview that fits a narrow row: a link becomes its host (with "/…" when it
 * has a path) and a Nostr reference its kind, so the words around them stay visible.
 */
export function compactPreview(text: string): string {
  return text
    .replace(URL_RE, (url) => {
      const host = displayHost(url);
      if (host === url) return url;
      const rest = url.replace(/^https?:\/\/[^/]+/i, "");
      return rest.length > 1 ? `${host}/…` : host;
    })
    .replace(NOSTR_RE, (_ref, kind: string) => `${kind.toLowerCase()}…`);
}
