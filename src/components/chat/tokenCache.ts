import type { ContentToken } from "@/components/chat/ChatContent";

interface CachedTokens {
  content: string;
  /** The tags the parse read: an edit can change a message's attachments and not its text. */
  tags: readonly string[][];
  tokens: ContentToken[];
}

/**
 * Tokenized bodies keyed by dialect and event id, surviving remounts. Content and
 * tags are compared on lookup, for synthesized events, `contentOverride` and edits.
 * Holds decrypted text: cleared on logout.
 */
export const TOKEN_CACHE = new Map<string, CachedTokens>();

const TOKEN_CACHE_MAX = 800;

function sameTags(a: readonly string[][], b: readonly string[][]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((tag, i) => tag.length === b[i].length && tag.every((field, j) => field === b[i][j]));
}

/** The tokens kept for `id`, when they were parsed from this content and these tags. */
export function cachedTokens(id: string, content: string, tags: readonly string[][]): ContentToken[] | undefined {
  const cached = TOKEN_CACHE.get(id);
  if (!cached || cached.content !== content || !sameTags(cached.tags, tags)) return undefined;
  // A fold rebuilds an edited message's tags: keep the newest array so the next look is by reference.
  cached.tags = tags;
  return cached.tokens;
}

export function cacheTokens(id: string, content: string, tags: readonly string[][], tokens: ContentToken[]): ContentToken[] {
  if (TOKEN_CACHE.size >= TOKEN_CACHE_MAX) {
    const oldest = TOKEN_CACHE.keys().next().value;
    if (oldest !== undefined) TOKEN_CACHE.delete(oldest);
  }
  TOKEN_CACHE.set(id, { content, tags, tokens });
  return tokens;
}

/** Drop a removed message's tokenized text, in every dialect. */
export function forgetTokenizedContent(eventId: string): void {
  for (const key of TOKEN_CACHE.keys()) if (key.endsWith(`:${eventId}`)) TOKEN_CACHE.delete(key);
}

export function clearTokenCache(): void {
  TOKEN_CACHE.clear();
}
