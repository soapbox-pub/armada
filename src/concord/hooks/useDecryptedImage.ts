import { useEffect, useState } from "react";

import { decryptImagePointer } from "@/concord/lib/image";
import type { ImagePointer } from "@/concord/lib/types";
import { useBlossomServers } from "@/hooks/useBlossomServers";
import { useMediaPolicy } from "@/hooks/useMediaPolicy";

import type { MediaPolicy } from "@/lib/mediaPolicy";

/**
 * Decrypt-once cache per (url, key, nonce). Past {@link MAX_CACHED} the least
 * recently used image nobody has mounted is dropped and its object URL revoked
 * after a grace period: an object URL keeps its Blob alive until revoked.
 */
const MAX_CACHED = 128;
/** Long enough for a caller that resolved the URL to have loaded it (a notification icon). */
const REVOKE_GRACE_MS = 30_000;
const cache = new Map<string, Promise<string>>();
const resolved = new Map<string, string>();
/** Mounted hooks showing each image; one in use is never revoked. */
const users = new Map<string, number>();

function cacheKey(image: ImagePointer): string {
  return `${image.url}\n${image.key}\n${image.nonce}`;
}

/** Most recently used last, so eviction walks from the front. */
function touch(ck: string, url: string): void {
  resolved.delete(ck);
  resolved.set(ck, url);
}

function evict(): void {
  for (const [ck, url] of resolved) {
    if (resolved.size <= MAX_CACHED) break;
    if (users.get(ck)) continue;
    resolved.delete(ck);
    cache.delete(ck);
    setTimeout(() => {
      if (resolved.get(ck) !== url) URL.revokeObjectURL(url);
    }, REVOKE_GRACE_MS);
  }
  // Failed or pending decrypts aren't in `resolved`; keep their map bounded too.
  for (const ck of cache.keys()) {
    if (cache.size <= MAX_CACHED * 2) break;
    if (!resolved.has(ck)) cache.delete(ck);
  }
}

function retain(ck: string): void {
  users.set(ck, (users.get(ck) ?? 0) + 1);
}

function release(ck: string): void {
  const n = (users.get(ck) ?? 1) - 1;
  if (n > 0) users.set(ck, n);
  else users.delete(ck);
  evict();
}

/**
 * Non-hook form of {@link useDecryptedImage} (e.g. for the notifier), sharing
 * its caches so one image never mints two object URLs. `servers` are Blossom
 * hosts tried after the pointer's own; `policy` is the viewer's media policy.
 */
export function resolveDecryptedImage(
  image: ImagePointer,
  servers?: readonly string[],
  policy?: MediaPolicy,
): Promise<string> {
  const ck = cacheKey(image);
  const ready = resolved.get(ck);
  if (ready) {
    touch(ck, ready);
    return Promise.resolve(ready);
  }

  let promise = cache.get(ck);
  if (!promise) {
    const pending = decryptImagePointer(image, undefined, servers, policy);
    promise = pending;
    cache.set(ck, pending);
    pending
      .then((u) => {
        // Cleared (logout) or superseded while decrypting: nobody will look this one up.
        if (cache.get(ck) !== pending) {
          setTimeout(() => URL.revokeObjectURL(u), REVOKE_GRACE_MS);
          return;
        }
        touch(ck, u);
        evict();
      })
      .catch(() => {
        if (cache.get(ck) === pending) cache.delete(ck);
      });
  }
  return promise;
}

/** Drop every decrypted image and revoke its object URL (logout: the previous account's plaintext). */
export function clearDecryptedImages(): void {
  for (const url of resolved.values()) URL.revokeObjectURL(url);
  resolved.clear();
  cache.clear();
}

/** Images held and in use, for tests. */
export function decryptedImagesHeld(): { resolved: number; inUse: number } {
  return { resolved: resolved.size, inUse: users.size };
}

/** Returns the decrypted object URL, or null while loading / on failure. */
export function useDecryptedImage(image: ImagePointer | undefined): string | null {
  const url = image?.url;
  const key = image?.key;
  const nonce = image?.nonce;
  const servers = useBlossomServers();
  const policy = useMediaPolicy();
  const [src, setSrc] = useState<string | null>(() =>
    image ? resolved.get(cacheKey(image)) ?? null : null,
  );

  useEffect(() => {
    if (!image || !url || !key || !nonce) {
      setSrc(null);
      return;
    }
    const ck = cacheKey(image);
    // Held from mount, so an image this hook shows (or is about to) is never revoked under it.
    retain(ck);
    const ready = resolved.get(ck);
    if (ready) {
      touch(ck, ready);
      setSrc(ready);
      return () => release(ck);
    }

    let cancelled = false;
    setSrc(null);
    resolveDecryptedImage(image, servers, policy)
      .then((u) => {
        if (!cancelled) setSrc(u);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });
    return () => {
      cancelled = true;
      release(ck);
    };
    // Server list and policy are read once per resolve, not re-applied to icons on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, key, nonce]);

  return src;
}

const NO_SRCS: ReadonlyMap<string, string> = new Map();
/** How many images {@link useDecryptedImages} fetches at once. */
const MANY_CONCURRENCY = 6;

/**
 * {@link useDecryptedImage} for a whole grid (a picker's community emoji): each image is
 * held while mounted, and `settled` turns true once every one has decrypted or failed,
 * so a caller that can't take them one by one renders the grid once.
 */
export function useDecryptedImages(images: readonly ImagePointer[]): { srcs: ReadonlyMap<string, string>; settled: boolean } {
  const servers = useBlossomServers();
  const policy = useMediaPolicy();
  const [state, setState] = useState<{ srcs: ReadonlyMap<string, string>; settled: boolean }>({ srcs: NO_SRCS, settled: images.length === 0 });

  useEffect(() => {
    if (images.length === 0) {
      setState({ srcs: NO_SRCS, settled: true });
      return;
    }
    let cancelled = false;
    const keys = images.map(cacheKey);
    for (const ck of keys) retain(ck);
    const srcs = new Map<string, string>();
    const queue = [...images];
    let left = images.length;
    const lane = async () => {
      for (let image = queue.shift(); image && !cancelled; image = queue.shift()) {
        const u = await resolveDecryptedImage(image, servers, policy).catch(() => undefined);
        if (u) srcs.set(image.url, u);
        left--;
      }
    };
    setState({ srcs: NO_SRCS, settled: false });
    void Promise.all(Array.from({ length: Math.min(MANY_CONCURRENCY, images.length) }, lane)).then(() => {
      if (!cancelled && left === 0) setState({ srcs, settled: true });
    });
    return () => {
      cancelled = true;
      for (const ck of keys) release(ck);
    };
    // Server list and policy are read once per resolve, as in useDecryptedImage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images]);

  return state;
}
