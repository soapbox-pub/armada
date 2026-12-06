/**
 * Reads someone is looking at right now: the open Channel's stream addresses, and
 * the ids its sealed history is being fetched by. Each relay's REQ queue sends a
 * read naming only these ahead of everything it holds (`reqScheduler.ts`), so a
 * channel tapped during a busy sync isn't answered after every page queued before it.
 */
import { useEffect } from "react";
import type { NostrFilter } from "@nostrify/types";

/**
 * Per holder (a mounted timeline), its addresses and the largest page it is hot for:
 * a member's key read on an open Channel's access plane is on screen, the plane's
 * whole read isn't. `holdsBulk`: its reads also hold bulk reads back while they are
 * out (`HotHold`). Removed on release.
 */
const holders = new Map<symbol, { pks: ReadonlySet<string>; maxLimit: number; holdsBulk: boolean }>();
/** Per holder (a fetch under way for an open Channel), the event ids it reads; removed on release. */
const idHolders = new Map<symbol, ReadonlySet<string>>();

function hold(map: Map<symbol, ReadonlySet<string>>, values: readonly string[]): () => void {
  const key = Symbol("hot");
  map.set(key, new Set(values));
  return () => void map.delete(key);
}

function held(map: Map<symbol, ReadonlySet<string>>, value: string): boolean {
  for (const set of map.values()) if (set.has(value)) return true;
  return false;
}

/** Mark `pks` hot until the returned release is called, for pages of at most `maxLimit`. */
export function holdHotAuthors(pks: readonly string[], maxLimit = Infinity, holdsBulk = false): () => void {
  const key = Symbol("hot");
  holders.set(key, { pks: new Set(pks), maxLimit, holdsBulk });
  return () => void holders.delete(key);
}

/** Mark event `ids` hot until the returned release is called: a point read for something on screen. */
export function holdHotIds(ids: readonly string[]): () => void {
  return hold(idHolders, ids);
}

/** Whether `pk` is hot for a page of `limit` (unlimited when absent). */
export function isHotAuthor(pk: string, limit = Infinity): boolean {
  for (const h of holders.values()) if (h.pks.has(pk) && limit <= h.maxLimit) return true;
  return false;
}

const isHotId = (id: string) => held(idHolders, id);

/**
 * Whether a REQ reads only what is on screen: every filter names authors, all hot,
 * or (naming none) ids, all hot.
 */
export function isHotRead(filters: readonly NostrFilter[]): boolean {
  if ((holders.size === 0 && idHolders.size === 0) || filters.length === 0) return false;
  return filters.every((f) =>
    f.authors !== undefined && f.authors.length > 0
      ? f.authors.every((pk) => isHotAuthor(pk, f.limit))
      : f.ids !== undefined && f.ids.length > 0 && f.ids.every(isHotId),
  );
}

/**
 * Whether a hot read also holds bulk reads back while it is out: only one naming
 * addresses held with `holdsBulk` (the key the open Channel waits on). A timeline's
 * reads go first without it, as the open Channel reads near constantly and every
 * sweep and inbox page would wait behind them.
 */
export function holdsBulkRead(filters: readonly NostrFilter[]): boolean {
  if (holders.size === 0 || filters.length === 0) return false;
  const holdsFor = (pk: string, limit = Infinity) => {
    for (const h of holders.values()) if (h.holdsBulk && h.pks.has(pk) && limit <= h.maxLimit) return true;
    return false;
  };
  return filters.every((f) => f.authors !== undefined && f.authors.length > 0 && f.authors.every((pk) => holdsFor(pk, f.limit)));
}

/**
 * Hold `pks` hot while mounted, for pages of at most `maxLimit`; `sig` changes only when
 * the set does. `holdsBulk`: see {@link holdsBulkRead}.
 */
export function useHotAuthors(pks: readonly string[] | undefined, sig: string, maxLimit = Infinity, holdsBulk = false): void {
  useEffect(() => {
    if (!pks || pks.length === 0) return;
    return holdHotAuthors(pks, maxLimit, holdsBulk);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, maxLimit, holdsBulk]);
}
