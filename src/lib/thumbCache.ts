/**
 * Thumbnails (`lib/imageThumb.ts`) kept across sessions, so a reload shows a
 * room's avatars from a few KB each instead of downloading, decoding and
 * re-encoding every full-size picture again, two at a time.
 *
 * Only thumbnails of http(s) images: a `blob:` source is this session's (a
 * Buzz-signed fetch, a decrypted picture) and its plaintext must not outlive
 * it. Cache Storage, so logout's purge deletes it.
 */

const CACHE_NAME = "armada-thumbs-v1";
const INDEX_KEY = "armada:thumb-cache-index";
/** Thumbnails kept; least recently used first out. */
const MAX_ENTRIES = 2000;
/** Total bytes kept. */
const BUDGET_BYTES = 48 * 1024 * 1024;
const INDEX_PERSIST_MS = 2_000;

/** Bytes and last use per key; bounded by {@link MAX_ENTRIES} on every store. */
type Index = Record<string, { b: number; u: number }>;
let index: Index | undefined;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
/** Bumped by {@link clearThumbCacheMemory}, so a write in flight across a logout is dropped. */
let generation = 0;

function available(): boolean {
  return typeof caches !== "undefined";
}

/** Whether a thumbnail of `src` may be kept on disk. */
export function persistableThumbSrc(src: string): boolean {
  return /^https?:\/\//i.test(src);
}

function loadIndex(): Index {
  if (index) return index;
  try {
    index = JSON.parse(localStorage.getItem(INDEX_KEY) ?? "{}") as Index;
  } catch {
    index = {};
  }
  return index;
}

function persistIndex(): void {
  if (persistTimer !== undefined) return;
  persistTimer = setTimeout(() => {
    persistTimer = undefined;
    try {
      localStorage.setItem(INDEX_KEY, JSON.stringify(loadIndex()));
    } catch { /* best effort: an unindexed entry is only never read */ }
  }, INDEX_PERSIST_MS);
}

const requestOf = (key: string) => `https://thumbs.invalid/${encodeURIComponent(key)}`;

/** The kept thumbnail for `key` (imageThumb's `<mode><bucket>|<src>`), or undefined. */
export async function cachedThumb(key: string): Promise<Blob | undefined> {
  // The index is synchronous, so a miss costs no Cache Storage round trip.
  if (!available() || !loadIndex()[key]) return undefined;
  try {
    const res = await (await caches.open(CACHE_NAME)).match(requestOf(key));
    const idx = loadIndex();
    if (!res) {
      delete idx[key];
      persistIndex();
      return undefined;
    }
    if (idx[key]) idx[key].u = Date.now();
    persistIndex();
    return await res.blob();
  } catch {
    return undefined;
  }
}

/** Keep a freshly made thumbnail under `key`. */
export async function storeThumb(key: string, blob: Blob): Promise<void> {
  if (!available() || blob.size === 0) return;
  const gen = generation;
  try {
    const cache = await caches.open(CACHE_NAME);
    if (gen !== generation) return;
    await cache.put(requestOf(key), new Response(blob, { headers: { "content-type": blob.type || "image/webp" } }));
    if (gen !== generation) {
      void cache.delete(requestOf(key));
      return;
    }
    const idx = loadIndex();
    idx[key] = { b: blob.size, u: Date.now() };
    const keys = Object.keys(idx);
    let total = 0;
    for (const k of keys) total += idx[k].b;
    if (keys.length > MAX_ENTRIES || total > BUDGET_BYTES) {
      let count = keys.length;
      for (const k of keys.sort((a, b) => idx[a].u - idx[b].u)) {
        if (count <= MAX_ENTRIES && total <= BUDGET_BYTES) break;
        if (k === key) continue;
        total -= idx[k].b;
        count--;
        delete idx[k];
        void cache.delete(requestOf(k));
      }
    }
    persistIndex();
  } catch { /* quota or private mode: just not kept */ }
}

/** Logout: forget the index in memory (Cache Storage and localStorage go with the purge). */
export function clearThumbCacheMemory(): void {
  generation++;
  index = undefined;
  clearTimeout(persistTimer);
  persistTimer = undefined;
}
