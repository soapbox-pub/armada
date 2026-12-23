/**
 * `NIndexedDB` applies NIP-09 inside its write transaction (the private
 * `applyDeletions`), deleting whatever of its author's rows a kind 5 names. A
 * tenant's kept kinds (`TenantOpts.keptKinds`) are out of a deletion's reach in
 * every engine, so each kind 5 reaches that pass without its targets of a kept
 * kind. The stored request is untouched. Deliberate coupling to the library's
 * internals: `ArmadaDB.test.ts` pins the behavior on every backend.
 */
import type { NIndexedDB } from "@nostrify/indexeddb";
import type { NostrEvent } from "@nostrify/nostrify";

/** The stored-row lookup `applyDeletions` is handed, inside its transaction. */
interface EventsStore {
  get(id: string): Promise<{ kind?: unknown } | undefined>;
}

type ApplyDeletions = (this: unknown, store: EventsStore, events: NostrEvent[]) => Promise<void>;

/**
 * Keep `kept()`'s kinds out of `db`'s NIP-09 pass. False, changing nothing, when
 * the library no longer has the method this wraps.
 */
export function keepKindsFromDeletion(db: NIndexedDB, kept: () => ReadonlySet<number> | undefined): boolean {
  const internals = db as unknown as { applyDeletions?: ApplyDeletions };
  const original = internals.applyDeletions;
  if (typeof original !== "function") return false;
  internals.applyDeletions = async function (store, events) {
    const keep = kept();
    if (!keep?.size || !events.some((event) => event.kind === 5)) return original.call(this, store, events);
    const scoped = await Promise.all(
      events.map((event) => (event.kind === 5 ? withoutKept(store, event, keep) : event)),
    );
    return original.call(this, store, scoped);
  };
  return true;
}

/** `request` without its targets of a kept kind, read in the write's own transaction. */
async function withoutKept(store: EventsStore, request: NostrEvent, keep: ReadonlySet<number>): Promise<NostrEvent> {
  const tags: string[][] = [];
  for (const tag of request.tags) {
    const [name, value] = tag;
    if (name === "e" && value) {
      const target = await store.get(value);
      if (typeof target?.kind === "number" && keep.has(target.kind)) continue;
    } else if (name === "a" && value && keep.has(Number(value.split(":")[0]))) {
      continue;
    }
    tags.push(tag);
  }
  return tags.length === request.tags.length ? request : { ...request, tags };
}
