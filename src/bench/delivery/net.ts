/**
 * Relays held in memory, answering NIP-01 filters, behind a link model: an RTT per
 * REQ, then the answer's bytes drained at a per-connection cap AND a cap shared by
 * every connection the device holds (a phone's one radio). Counts every REQ and byte.
 * With `link` undefined answers arrive at once and only the counts matter.
 */
import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { matchFilters } from "nostr-tools";

export interface LinkModel {
  rttMs: number;
  /** Per relay connection, KB/s. */
  perConnKBps: number;
  /** Across all connections, KB/s; Infinity for a desktop on a fat pipe. */
  deviceKBps: number;
}

export interface Traffic {
  reqs: number;
  /** Bytes the relays answered with (JSON of each event), whether or not the reader waited for them. */
  bytes: number;
  /** Bytes of answers abandoned mid-transfer (a timeout or a caller leaving). */
  abandonedBytes: number;
  events: number;
  timeouts: number;
}

export const newTraffic = (): Traffic => ({ reqs: 0, bytes: 0, abandonedBytes: 0, events: 0, timeouts: 0 });

interface Transfer {
  relay: string;
  progress?: () => void;
  left: number;
  total: number;
  done: () => void;
  fail: (e: unknown) => void;
}

/** Processor-sharing drain of in-flight answers, ticked in real time. */
class Link {
  private readonly active = new Set<Transfer>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = 0;
  constructor(private readonly model: LinkModel) {}

  send(relay: string, bytes: number, signal: AbortSignal | undefined, traffic: Traffic, progress?: () => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const t: Transfer = {
        relay,
        progress,
        left: bytes,
        total: bytes,
        done: () => {
          this.active.delete(t);
          resolve();
        },
        fail: (e) => {
          this.active.delete(t);
          traffic.abandonedBytes += t.left;
          reject(e);
        },
      };
      const onAbort = () => t.fail(signal?.reason ?? new Error("aborted"));
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      setTimeout(() => {
        if (signal?.aborted) return;
        if (t.left <= 0) return t.done();
        this.active.add(t);
        this.kick();
      }, this.model.rttMs);
    });
  }

  private kick(): void {
    if (this.timer) return;
    this.last = performance.now();
    const tick = () => {
      const now = performance.now();
      const dt = (now - this.last) / 1000;
      this.last = now;
      this.drain(dt);
      this.timer = this.active.size > 0 ? setTimeout(tick, 10) : undefined;
    };
    this.timer = setTimeout(tick, 10);
  }

  /** Water-fill the device cap over relays (each at most its connection cap), then split each relay's share evenly. */
  private drain(dt: number): void {
    const byRelay = new Map<string, Transfer[]>();
    for (const t of this.active) {
      const list = byRelay.get(t.relay);
      if (list) list.push(t);
      else byRelay.set(t.relay, [t]);
    }
    let budget = this.model.deviceKBps * 1024 * dt;
    const conn = this.model.perConnKBps * 1024 * dt;
    let relays = [...byRelay.keys()];
    const share = new Map<string, number>();
    while (relays.length > 0 && budget > 0) {
      const each = budget / relays.length;
      const capped = relays.filter((r) => conn - (share.get(r) ?? 0) <= each);
      if (capped.length === 0) {
        for (const r of relays) share.set(r, (share.get(r) ?? 0) + each);
        budget = 0;
        break;
      }
      for (const r of capped) {
        budget -= conn - (share.get(r) ?? 0);
        share.set(r, conn);
      }
      relays = relays.filter((r) => !capped.includes(r));
    }
    for (const [relay, list] of byRelay) {
      let give = share.get(relay) ?? 0;
      // Even split; what a finishing transfer leaves goes to the rest.
      const queue = [...list].sort((a, b) => a.left - b.left);
      while (queue.length > 0) {
        const each = give / queue.length;
        const t = queue.shift()!;
        const took = Math.min(each, t.left);
        t.left -= took;
        // Events arrive as bytes do: the reader hears from the relay.
        if (took > 0) t.progress?.();
        give -= took;
        if (t.left <= 0) t.done();
      }
    }
  }
}

export class Relays {
  traffic = newTraffic();
  private readonly stores = new Map<string, NostrEvent[]>();
  private link: Link | undefined;

  constructor(readonly urls: string[], link?: LinkModel) {
    for (const u of urls) this.stores.set(u, []);
    this.setLink(link);
  }

  /** Swap the link (undefined: answers at once) and start counting afresh. */
  setLink(link: LinkModel | undefined): void {
    this.link = link ? new Link(link) : undefined;
    this.traffic = newTraffic();
  }

  publish(events: NostrEvent[], urls = this.urls): void {
    for (const u of urls) this.stores.get(u)!.push(...events);
  }

  /** Every event on `url`, for sizing what a relay holds. */
  held(url: string): NostrEvent[] {
    return this.stores.get(url)!;
  }

  /** The NPool surface the app's readers use: `relay(url).query`. */
  pool(): { relay: (url: string) => { query: (f: NostrFilter[], o?: { signal?: AbortSignal }) => Promise<NostrEvent[]> } } {
    return {
      relay: (url) => ({
        query: (filters, opts) => this.query(url, filters, opts?.signal),
        queryStrict: (filters: NostrFilter[], opts?: { signal?: AbortSignal; idleMs?: number }) => this.query(url, filters, opts?.signal, opts?.idleMs),
      }),
    };
  }

  /** `idleMs`: fail after that long with nothing arriving (the app's strict query), else only on `signal`. */
  async query(url: string, filters: NostrFilter[], signal?: AbortSignal, idleMs?: number): Promise<NostrEvent[]> {
    this.traffic.reqs++;
    const store = this.stores.get(url) ?? [];
    const out: NostrEvent[] = [];
    for (const f of filters) {
      const hits = store.filter((e) => matchFilters([{ ...f, limit: undefined }], e)).sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
      out.push(...hits.slice(0, f.limit ?? hits.length));
    }
    let bytes = 0;
    for (const e of out) bytes += JSON.stringify(e).length;
    this.traffic.bytes += bytes;
    this.traffic.events += out.length;
    if (this.link) {
      const idle = idleMs !== undefined ? new AbortController() : undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const touch = () => {
        if (!idle) return;
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(new DOMException("idle", "TimeoutError")), idleMs);
      };
      touch();
      const both = idle ? (signal ? AbortSignal.any([signal, idle.signal]) : idle.signal) : signal;
      try {
        await this.link.send(url, bytes, both, this.traffic, touch);
        clearTimeout(timer);
      } catch (e) {
        clearTimeout(timer);
        if (String((e as Error)?.name ?? e).includes("Timeout")) this.traffic.timeouts++;
        throw e;
      }
    }
    return out;
  }
}
