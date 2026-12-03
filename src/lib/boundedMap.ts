/**
 * A Map with a ceiling, for state held at module scope (a cache, a memo, a
 * dedupe set). A module-level Map lives for the whole session, and on a phone the
 * WebView renderer is killed outright once it grows past what the device allows,
 * so every such map needs a bound that holds however long the app stays open.
 *
 *  - `max` entries always, and `maxSize` units of `sizeOf` (chars, bytes) when the
 *    values vary in size: a count alone let caches of 28 KB wraps reach hundreds of MB.
 *  - Least recently used goes first; `get` counts as a use unless `touchOnGet` is false.
 *  - Cleared on logout unless `keepOnLogout` (only for facts about public content,
 *    never decrypted data or anything account-scoped).
 *  - Reported to the profiling build's memory census as `<name>` (entries) and
 *    `<name>:size` (units), so a leak run shows it.
 *
 * Module-level Maps and Sets that are not one of these are listed, with why they are
 * bounded, in `scripts/memory/module-caches.json` (see `moduleCaches.test.ts`).
 */
import { registerMemoryProbe } from "@/lib/memoryProbes";

export interface BoundedMapOptions<K, V> {
  /** Census name; also what a reader of the ledger searches for. */
  name: string;
  /** Most entries held. */
  max: number;
  /** Most total `sizeOf` held. */
  maxSize?: number;
  /** One entry's size, in whatever unit `maxSize` counts. Required with `maxSize`. */
  sizeOf?: (value: V, key: K) => number;
  /** Whether a `get` hit moves the entry to the back of the eviction order. Default true. */
  touchOnGet?: boolean;
  /** Survive logout. Default false. */
  keepOnLogout?: boolean;
  /**
   * Entries untouched this long go too (a `get` touches unless `touchOnGet` is false), for a
   * cache whose hits all come soon after a set: past that it only holds memory.
   */
  maxAgeMs?: number;
  /** Told about each entry the bound evicts (not ones deleted or cleared): to revoke a URL, say. */
  onEvict?: (value: V, key: K) => void;
}

const registry = new Set<BoundedMap<unknown, unknown>>();

export class BoundedMap<K, V> {
  private readonly map = new Map<K, { value: V; size: number; at: number }>();
  private ageTimer: ReturnType<typeof setTimeout> | undefined;
  private total = 0;
  /** Lookups answered and not, and entries the bound pushed out: whether a budget earns its memory. */
  private hits = 0;
  private misses = 0;
  private evicted = 0;
  /** `has` lookups, apart: some callers check membership before acting, others only to dedupe. */
  private hasHits = 0;
  private hasMisses = 0;

  constructor(private readonly opts: BoundedMapOptions<K, V>) {
    if (opts.maxSize !== undefined && !opts.sizeOf) throw new Error(`BoundedMap ${opts.name}: maxSize needs sizeOf`);
    registry.add(this as BoundedMap<unknown, unknown>);
    registerMemoryProbe(opts.name, () => this.map.size);
    if (opts.maxSize !== undefined) registerMemoryProbe(`${opts.name}:size`, () => this.total);
    registerMemoryProbe(`${opts.name}:hits`, () => this.hits);
    registerMemoryProbe(`${opts.name}:misses`, () => this.misses);
    registerMemoryProbe(`${opts.name}:evicted`, () => this.evicted);
    registerMemoryProbe(`${opts.name}:hasHits`, () => this.hasHits);
    registerMemoryProbe(`${opts.name}:hasMisses`, () => this.hasMisses);
  }

  get size(): number {
    return this.map.size;
  }

  /** Whether logout leaves this map alone. */
  get keepsOnLogout(): boolean {
    return this.opts.keepOnLogout === true;
  }

  /** Total `sizeOf` of what is held (0 without `sizeOf`). */
  get totalSize(): number {
    return this.total;
  }

  has(key: K): boolean {
    const found = this.map.has(key);
    if (found) this.hasHits++;
    else this.hasMisses++;
    return found;
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    if (this.opts.touchOnGet !== false) {
      this.map.delete(key);
      this.map.set(key, entry);
      if (this.opts.maxAgeMs !== undefined) entry.at = Date.now();
    }
    return entry.value;
  }

  /** The value without counting a use. */
  peek(key: K): V | undefined {
    return this.map.get(key)?.value;
  }

  set(key: K, value: V): this {
    const prior = this.map.get(key);
    if (prior) {
      this.map.delete(key);
      this.total -= prior.size;
    }
    const size = this.opts.sizeOf ? this.opts.sizeOf(value, key) : 0;
    this.map.set(key, { value, size, at: Date.now() });
    this.total += size;
    this.enforce(key);
    this.scheduleAging();
    return this;
  }

  delete(key: K): boolean {
    const entry = this.map.get(key);
    if (!entry) return false;
    this.map.delete(key);
    this.total -= entry.size;
    return true;
  }

  clear(): void {
    this.map.clear();
    this.total = 0;
    clearTimeout(this.ageTimer);
    this.ageTimer = undefined;
  }

  keys(): IterableIterator<K> {
    return this.map.keys();
  }

  *values(): IterableIterator<V> {
    for (const entry of this.map.values()) yield entry.value;
  }

  *entries(): IterableIterator<[K, V]> {
    for (const [key, entry] of this.map) yield [key, entry.value];
  }

  [Symbol.iterator](): IterableIterator<[K, V]> {
    return this.entries();
  }

  /**
   * One timer, for when the oldest entry comes of age, and none while the map is empty. The
   * map is in order of last touch, so the oldest are at the front.
   */
  private scheduleAging(): void {
    const { maxAgeMs } = this.opts;
    if (maxAgeMs === undefined || this.ageTimer !== undefined) return;
    const oldest = this.map.values().next();
    if (oldest.done) return;
    this.ageTimer = setTimeout(() => {
      this.ageTimer = undefined;
      const cutoff = Date.now() - maxAgeMs;
      for (const [key, entry] of this.map) {
        if (entry.at > cutoff) break;
        this.map.delete(key);
        this.total -= entry.size;
        this.evicted++;
        this.opts.onEvict?.(entry.value, key);
      }
      this.scheduleAging();
    }, Math.max(0, oldest.value.at + maxAgeMs - Date.now()) + 1_000);
    // Not what keeps a Node process (a test) alive.
    (this.ageTimer as { unref?: () => void }).unref?.();
  }

  /** Evict from the front until within bounds; the entry just set is never the one evicted. */
  private enforce(keep: K): void {
    const { max, maxSize, onEvict } = this.opts;
    for (const [key, entry] of this.map) {
      if (this.map.size <= max && (maxSize === undefined || this.total <= maxSize)) return;
      if (key === keep) continue;
      this.map.delete(key);
      this.total -= entry.size;
      this.evicted++;
      onEvict?.(entry.value, key);
    }
  }
}

/** Empty every BoundedMap not marked `keepOnLogout` (logout's purge). */
export function clearBoundedMaps(): void {
  for (const map of registry) if (!map.keepsOnLogout) map.clear();
}
