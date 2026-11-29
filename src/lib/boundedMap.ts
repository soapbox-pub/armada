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
  /** Told about each entry the bound evicts (not ones deleted or cleared): to revoke a URL, say. */
  onEvict?: (value: V, key: K) => void;
}

const registry = new Set<BoundedMap<unknown, unknown>>();

export class BoundedMap<K, V> {
  private readonly map = new Map<K, { value: V; size: number }>();
  private total = 0;

  constructor(private readonly opts: BoundedMapOptions<K, V>) {
    if (opts.maxSize !== undefined && !opts.sizeOf) throw new Error(`BoundedMap ${opts.name}: maxSize needs sizeOf`);
    registry.add(this as BoundedMap<unknown, unknown>);
    registerMemoryProbe(opts.name, () => this.map.size);
    if (opts.maxSize !== undefined) registerMemoryProbe(`${opts.name}:size`, () => this.total);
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
    return this.map.has(key);
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.opts.touchOnGet !== false) {
      this.map.delete(key);
      this.map.set(key, entry);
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
    this.map.set(key, { value, size });
    this.total += size;
    this.enforce(key);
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

  /** Evict from the front until within bounds; the entry just set is never the one evicted. */
  private enforce(keep: K): void {
    const { max, maxSize, onEvict } = this.opts;
    for (const [key, entry] of this.map) {
      if (this.map.size <= max && (maxSize === undefined || this.total <= maxSize)) return;
      if (key === keep) continue;
      this.map.delete(key);
      this.total -= entry.size;
      onEvict?.(entry.value, key);
    }
  }
}

/** Empty every BoundedMap not marked `keepOnLogout` (logout's purge). */
export function clearBoundedMaps(): void {
  for (const map of registry) if (!map.keepsOnLogout) map.clear();
}
