import type { ArmadaKV, ArmadaKVEntry } from "./types";

/** Entries a page carries: small enough that a page of large values stays cheap to hold. */
export const KV_PAGE = 128;

/**
 * A prefix's entries a page at a time, in key order. For a scan over a prefix
 * that can grow with use (a cache of plaintext, say): listing it whole holds
 * every value at once, and on Android builds the whole answer as one native
 * string, which a large enough cache turns into an OutOfMemoryError.
 */
export async function* kvPages<T>(kv: ArmadaKV, prefix: string, pageSize = KV_PAGE): AsyncGenerator<ArmadaKVEntry<T>[]> {
  let start: string | undefined;
  for (;;) {
    const page = await kv.list<T>({ prefix, ...(start !== undefined ? { start } : {}) }, { limit: pageSize });
    if (page.length > 0) yield page;
    if (page.length < pageSize) return;
    // `start` is inclusive: the smallest key after the last one read.
    start = `${page[page.length - 1]!.key}\u0000`;
  }
}
