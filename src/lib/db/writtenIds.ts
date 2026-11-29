/**
 * Per-tenant memory of committed event ids, so re-writes are skipped (the relay
 * layer re-caches the same events across rounds: 1024 rows cost 6518 writes).
 * Ids hash content, so this is a dedupe that can't go stale.
 *  - Record only AFTER the write resolves ("resolved means durable" — parked
 *    wraps are ACKed on it).
 *  - {@link forget} on every `remove()` (filters can't be mapped to ids).
 *  - FIFO-bounded to keep long-lived tabs flat.
 */

/** Ids per tenant store. Sized for a session's traffic, not a database. */
const MAX_IDS = 20_000;
/**
 * Ids across every tenant. A store lives for the session and there is one per
 * community and relay touched, so the per-tenant cap alone grew with how many
 * were opened; past this the largest tenant gives up its oldest.
 */
export const MAX_IDS_TOTAL = 40_000;

const all = new Set<WrittenIds>();
let total = 0;

export class WrittenIds {
  private ids = new Set<string>();

  constructor() {
    all.add(this);
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Record `id` as committed. Call only after the write has resolved. */
  add(id: string): void {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    total++;
    if (this.ids.size > MAX_IDS) this.dropOldest();
    if (total > MAX_IDS_TOTAL) largest()?.dropOldest();
  }

  /** Drop everything (on `remove()`, whose filter can't be evaluated here). */
  forget(): void {
    total -= this.ids.size;
    this.ids.clear();
  }

  get size(): number {
    return this.ids.size;
  }

  private dropOldest(): void {
    // Set iterates in insertion order.
    const oldest = this.ids.keys().next();
    if (oldest.done) return;
    this.ids.delete(oldest.value);
    total--;
  }
}

function largest(): WrittenIds | undefined {
  let best: WrittenIds | undefined;
  for (const w of all) if (!best || w.size > best.size) best = w;
  return best;
}
