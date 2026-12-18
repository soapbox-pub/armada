import { useEffect, useState } from "react";

import { decryptImagePointer, type ImageReadOptions } from "@/concord/lib/image";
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

// The hash too: a pointer naming another image's hash must not reuse its success.
function cacheKey(image: ImagePointer): string {
  return `${image.url}\n${image.key}\n${image.nonce}\n${image.hash}`;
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
  opts?: ImageReadOptions,
): Promise<string> {
  const ck = cacheKey(image);
  const ready = resolved.get(ck);
  if (ready) {
    touch(ck, ready);
    return Promise.resolve(ready);
  }

  let promise = cache.get(ck);
  if (!promise) {
    const pending = decryptImagePointer(image, undefined, servers, policy, opts);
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
export function useDecryptedImage(image: ImagePointer | undefined, opts?: ImageReadOptions): string | null {
  return useDecryptedImageState(image, opts).src;
}

/**
 * {@link useDecryptedImage}, telling a read that failed from one still under way, so a
 * caller can show its fallback rather than hold an empty place for good.
 */
export function useDecryptedImageState(image: ImagePointer | undefined, opts?: ImageReadOptions): { src: string | null; failed: boolean } {
  const url = image?.url;
  const key = image?.key;
  const nonce = image?.nonce;
  const hash = image?.hash;
  const servers = useBlossomServers();
  const policy = useMediaPolicy();
  const [state, setState] = useState<{ src: string | null; failed: boolean }>(() => ({
    src: image ? resolved.get(cacheKey(image)) ?? null : null,
    failed: false,
  }));

  useEffect(() => {
    if (!image || !url || !key || !nonce) {
      setState({ src: null, failed: false });
      return;
    }
    const ck = cacheKey(image);
    // Held from mount, so an image this hook shows (or is about to) is never revoked under it.
    retain(ck);
    const ready = resolved.get(ck);
    if (ready) {
      touch(ck, ready);
      setState({ src: ready, failed: false });
      return () => release(ck);
    }

    let cancelled = false;
    setState({ src: null, failed: false });
    resolveDecryptedImage(image, servers, policy, opts)
      .then((u) => {
        if (!cancelled) setState({ src: u, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ src: null, failed: true });
      });
    return () => {
      cancelled = true;
      release(ck);
    };
    // Server list, policy and options are read once per resolve, not re-applied to icons on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, key, nonce, hash]);

  return state;
}

const NO_SRCS: ReadonlyMap<string, string> = new Map();
/** How many images {@link useDecryptedImages} fetches at once. */
const MANY_CONCURRENCY = 6;

/** How long one picker image may take before the grid gives up on it. */
const MANY_IMAGE_TIMEOUT_MS = 8_000;
/** When the grid shows with what has decrypted so far, the rest left out until the next open. */
const MANY_SETTLE_MS = 3_000;

/**
 * {@link useDecryptedImage} for a whole grid (a picker's community emoji): each image is
 * held while mounted, and `settled` turns true once every one has decrypted or failed,
 * or by {@link MANY_SETTLE_MS} with those that have, so a caller that can't take them
 * one by one renders the grid once; images already decrypted are there from the start.
 */
export function useDecryptedImages(images: readonly ImagePointer[], opts?: ImageReadOptions): { srcs: ReadonlyMap<string, string>; settled: boolean } {
  const servers = useBlossomServers();
  const policy = useMediaPolicy();
  const [state, setState] = useState<{ srcs: ReadonlyMap<string, string>; settled: boolean }>(() => held(images));

  useEffect(() => {
    const start = held(images);
    setState(start);
    if (start.settled) return;
    let cancelled = false;
    let settled = false;
    const keys = images.map(cacheKey);
    for (const ck of keys) retain(ck);
    const srcs = new Map(start.srcs);
    const queue = images.filter((image) => !srcs.has(image.url));
    const settle = () => {
      if (cancelled || settled) return;
      settled = true;
      setState({ srcs, settled: true });
    };
    const lane = async () => {
      for (let image = queue.shift(); image && !cancelled && !settled; image = queue.shift()) {
        const gaveUp = new Promise<undefined>((resolve) => setTimeout(resolve, MANY_IMAGE_TIMEOUT_MS, undefined));
        const u = await Promise.race([resolveDecryptedImage(image, servers, policy, opts).catch(() => undefined), gaveUp]);
        if (u && !settled) srcs.set(image.url, u);
      }
    };
    const deadline = setTimeout(settle, MANY_SETTLE_MS);
    void Promise.all(Array.from({ length: Math.min(MANY_CONCURRENCY, queue.length) }, lane)).then(settle);
    return () => {
      cancelled = true;
      clearTimeout(deadline);
      for (const ck of keys) release(ck);
    };
    // Server list, policy and options are read once per resolve, as in useDecryptedImage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images]);

  return state;
}

/** What of `images` is already decrypted, settled when that is all of them. */
function held(images: readonly ImagePointer[]): { srcs: ReadonlyMap<string, string>; settled: boolean } {
  if (images.length === 0) return { srcs: NO_SRCS, settled: true };
  const srcs = new Map<string, string>();
  for (const image of images) {
    const ready = resolved.get(cacheKey(image));
    if (ready) srcs.set(image.url, ready);
  }
  return { srcs: srcs.size > 0 ? srcs : NO_SRCS, settled: srcs.size === images.length };
}
