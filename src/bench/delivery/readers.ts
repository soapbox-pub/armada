/**
 * What a member's device does to collect its writer keys, per delivery mechanism and
 * storage model. D1-today runs the app's own `readAccessPlanes`; the prototypes mirror
 * its paging (`readPlaneNow`), its page timeout and its partial-read rule. Pickup mirrors
 * `adoptWriterDeliveries`: only deliveries naming the live epoch's address, my blob at
 * my locator, the secret checked against that address, my certificate verified.
 */
import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

import { readAccessPlanes } from "@/concord/hooks/useChannelAccess";
import { accessPlane, parseDelivery } from "@/concord/lib/delivery";
import { bytesToHex, channelWriterGroupKey, hex32, writerScope, type GroupKey } from "@/concord/lib/derive";
import { decodeWrappedKey, myLocator } from "@/concord/lib/rekey";
import { base64ToBytes } from "@/lib/base64";
import { openWrapsBatched, type OpenedEvent } from "@/concord/lib/stream";
import { certDigest, verifyWriterCert } from "@/concord/lib/writers";
import type { ArmadaDB } from "@/lib/db/types";
import { verifyEventsOnce } from "@/lib/verifyCache";
import { ecDecryptBatch, ecVerifyBatch } from "@/lib/verifyPool";

import type { Relays } from "./net";
import { inboxOf, tagOf, type LiveWriter, type Mechanism, type World } from "./world";

/** The app's constants for a plane page (useChannelAccess.ts). */
const PAGE = 200;
const PAGES = 6;
const WALL = 10_000;
const PAGE_TIMEOUT_MS = 25_000;
/** Production's re-reads of an owed writer key: the backoff, then the 60 s interval. */
const RETRY_AT_MS = [1_500, 3_000, 5_000, 7_500, 10_000, 13_000, 16_000, 20_000];
const PERIODIC_MS = 60_000;

export type Storage = "memory" | "persist-mine" | "persist-all";

export interface Decrypter {
  decrypt(pk: string, ct: string): Promise<string>;
}

export interface ReadOutcome {
  /** ms from the read's start until each owed Channel was postable; absent = never within the deadline. */
  unlockedAt: Map<string, number>;
  attempts: number;
  wrapsOpened: number;
  openMs: number;
  decrypts: number;
  db: { writes: number; writeMs: number; reads: number; readMs: number };
}

const newOutcome = (): ReadOutcome => ({ unlockedAt: new Map(), attempts: 0, wrapsOpened: 0, openMs: 0, decrypts: 0, db: { writes: 0, writeMs: 0, reads: 0, readMs: 0 } });

/** Take what an opened delivery batch hands `me` for `l` (adoptWriterDeliveries). */
async function pickupWriter(opened: readonly OpenedEvent[], l: LiveWriter, w: World, signer: Decrypter, out: ReadOutcome): Promise<boolean> {
  const scopeHex = bytesToHex(writerScope(hex32(l.ch)));
  const named = opened.map((o) => parseDelivery(o)).filter((d) => d && d.form === "access" && d.scopeIdHex === scopeHex && d.newEpoch === BigInt(l.epoch) && d.writer === l.writerPk);
  let cert = false;
  let key = false;
  for (const d of named) {
    if (!cert && d!.certs.some(([r, c]) => r === w.me && verifyWriterCert(l.certifierPk, certDigest(w.community.id, hex32(l.ch), l.epoch, hex32(w.me)), c))) cert = true;
    if (key) continue;
    const loc = myLocator(d!.deliverer, w.me, scopeHex, BigInt(l.epoch));
    for (const b of d!.blobs.filter((b) => b.locator.toLowerCase() === loc)) {
      out.decrypts++;
      try {
        const secret = decodeWrappedKey(base64ToBytes(await signer.decrypt(d!.deliverer, b.wrapped)), hex32(scopeHex), BigInt(l.epoch));
        if (channelWriterGroupKey(secret, hex32(l.ch), l.epoch).pk === l.writerPk) key = true;
      } catch {
        /* a signer that failed or a blob that didn't open: owed still */
      }
      if (key) break;
    }
  }
  return key && cert;
}

/** D2's keyring: one decrypt for every Channel the rotation moved. */
async function pickupKeyring(opened: readonly OpenedEvent[], live: LiveWriter[], w: World, signer: Decrypter, out: ReadOutcome): Promise<string[]> {
  for (const o of opened) {
    if (!o.tags.some((t) => t[0] === "delivery" && t[1] === "keyring")) continue;
    out.decrypts++;
    let keys: Array<{ ch: string; epoch: number; key: string }>;
    try {
      keys = JSON.parse(await signer.decrypt(o.author, o.content));
    } catch {
      continue;
    }
    const took: string[] = [];
    for (const l of live) {
      const k = keys.find((x) => x.ch === l.ch && x.epoch === l.epoch);
      const cert = o.tags.find((t) => t[0] === "cert" && t[1] === l.ch)?.[2];
      if (!k || !cert) continue;
      const secret = decodeWrappedKey(base64ToBytes(k.key), writerScope(hex32(l.ch)), BigInt(l.epoch));
      if (channelWriterGroupKey(secret, hex32(l.ch), l.epoch).pk !== l.writerPk) continue;
      if (!verifyWriterCert(l.certifierPk, certDigest(w.community.id, hex32(l.ch), l.epoch, hex32(w.me)), cert)) continue;
      took.push(l.ch);
    }
    if (took.length > 0) return took;
  }
  return [];
}

/** Open what no relay served before this session, as the app's id memo does. */
async function openAll(wraps: NostrEvent[], streamOf: (pk: string) => GroupKey | undefined, out: ReadOutcome, seen: Set<string>): Promise<OpenedEvent[]> {
  const items = wraps.flatMap((wrap) => {
    const stream = streamOf(wrap.pubkey);
    if (!stream || seen.has(wrap.id)) return [];
    seen.add(wrap.id);
    return [{ wrap, stream }];
  });
  if (items.length === 0) return [];
  const t = performance.now();
  const opened = await openWrapsBatched(items, (seals) => verifyEventsOnce(seals, ecVerifyBatch), 5, ecDecryptBatch);
  out.openMs += performance.now() - t;
  out.wrapsOpened += items.length;
  return opened.filter((o): o is NonNullable<typeof o> => o !== undefined);
}

/** One filter off one relay, newest first, the way `readPlaneNow` pages a plane. */
async function paged(relays: Relays, url: string, base: NostrFilter, since: number | undefined, onPage: (got: NostrEvent[]) => Promise<void>): Promise<void> {
  const seen = new Set<string>();
  const ask = (b: { limit: number; until?: number; since?: number }) =>
    relays.query(url, [{ ...base, ...(since !== undefined ? { since } : {}), ...b }], AbortSignal.timeout(PAGE_TIMEOUT_MS));
  const take = async (got: NostrEvent[]) => {
    const added = got.filter((e) => !seen.has(e.id));
    for (const e of added) seen.add(e.id);
    if (added.length > 0) await onPage(added);
    return added.length;
  };
  let until: number | undefined;
  for (let page = 0; page < PAGES; page++) {
    const got = await ask({ limit: PAGE, ...(until !== undefined ? { until } : {}) });
    const added = await take(got);
    if (got.length < PAGE) break;
    if (added === 0 && until !== undefined) {
      await take(await ask({ limit: WALL, since: Math.max(until, since ?? 0), until }));
      until -= 1;
      continue;
    }
    until = Math.min(...got.map((e) => e.created_at));
  }
}

/** A device's persisted access state: opened deliveries in a tenant, a read cursor per relay and filter in KV. */
export class AccessStore {
  constructor(private readonly db: ArmadaDB, private readonly mode: Exclude<Storage, "memory">) {}
  private tenant() {
    return this.db.tenant("bench:access");
  }
  async cursor(key: string, out: ReadOutcome): Promise<number | undefined> {
    const t = performance.now();
    const v = await this.db.kv.get(`bench:cur:${key}`);
    out.db.reads++;
    out.db.readMs += performance.now() - t;
    return typeof v === "number" ? v : undefined;
  }
  async setCursor(key: string, at: number, out: ReadOutcome): Promise<void> {
    const t = performance.now();
    await this.db.kv.set(`bench:cur:${key}`, at);
    out.db.writes++;
    out.db.writeMs += performance.now() - t;
  }
  /** Store what was opened: everything, or only what carries something for `me`. */
  async put(opened: readonly OpenedEvent[], mine: (o: OpenedEvent) => boolean, out: ReadOutcome): Promise<void> {
    const keep = this.mode === "persist-all" ? opened : opened.filter(mine);
    if (keep.length === 0) return;
    const t = performance.now();
    const store = this.tenant();
    for (const o of keep) {
      await store.event({ id: o.rumorId, pubkey: o.author, created_at: o.createdAt, kind: o.kind, tags: o.tags, content: o.content } as never);
    }
    out.db.writes += keep.length;
    out.db.writeMs += performance.now() - t;
  }
  async all(out: ReadOutcome): Promise<OpenedEvent[]> {
    const t = performance.now();
    const rows = await this.tenant().query([{ kinds: [3303] }]);
    out.db.reads++;
    out.db.readMs += performance.now() - t;
    return rows.map((r) => ({ rumorId: r.id, author: r.pubkey, kind: r.kind, content: r.content, tags: r.tags, ms: r.created_at * 1000, createdAt: r.created_at }));
  }
}

export interface ReadCtx {
  world: World;
  relays: Relays;
  signer: Decrypter;
  /** The live writers this member owes keys for. */
  live: LiveWriter[];
  storage: Storage;
  store?: AccessStore;
  deadlineMs: number;
}

/** One attempt's network walk, per mechanism; pickups run as pages arrive. */
async function attempt(m: Mechanism, ctx: ReadCtx, out: ReadOutcome, t0: number, seen: Set<string>): Promise<void> {
  const { world: w, relays, live } = ctx;
  const owed = () => live.filter((l) => !out.unlockedAt.has(l.ch));
  const mark = (ch: string) => {
    if (!out.unlockedAt.has(ch)) out.unlockedAt.set(ch, performance.now() - t0);
  };
  const planes = new Map(w.channels.map((ch) => [accessPlane(w.community, hex32(ch)).pk, { ch, plane: accessPlane(w.community, hex32(ch)) }]));
  const isMine = (o: OpenedEvent) => {
    const d = parseDelivery(o);
    if (d) return d.blobs.some((b) => b.locator.toLowerCase() === myLocator(d.deliverer, w.me, d.scopeIdHex, d.newEpoch));
    return o.tags.some((t) => t[0] === "delivery" && t[1] === "keyring");
  };
  const handle = async (opened: OpenedEvent[], byCh: (o: OpenedEvent) => string | undefined) => {
    if (ctx.store) await ctx.store.put(opened, isMine, out);
    if (m === "D2") {
      for (const ch of await pickupKeyring(opened, owed(), w, ctx.signer, out)) mark(ch);
      return;
    }
    for (const l of owed()) {
      const mineHere = opened.filter((o) => byCh(o) === l.ch);
      if (mineHere.length > 0 && (await pickupWriter(mineHere, l, w, ctx.signer, out))) mark(l.ch);
    }
  };

  if (m === "D1" && ctx.storage === "memory") {
    // The app's own read, as useWriterAccess calls it.
    const owedNow = owed().map((l) => l.ch);
    const pending: Promise<void>[] = [];
    const t = performance.now();
    const data = await readAccessPlanes(relays.pool() as never, w.community, owedNow, new AbortController().signal, {
      partial: true,
      onOpened: (batch) => {
        const p = handle(batch.map((b) => b.opened), (o) => batch.find((b) => b.opened === o)?.channelIdHex);
        pending.push(p);
        return p;
      },
      // As useWriterAccess: a Channel is wanted while its key is still owed.
      wanted: (ch) => !out.unlockedAt.has(ch),
    });
    out.openMs += performance.now() - t;
    out.wrapsOpened += data.length;
    await Promise.all(pending);
    const byWrap = new Map(data.map((d) => [d.opened, d.channelIdHex]));
    await handle(data.map((d) => d.opened), (o) => byWrap.get(o));
    return;
  }

  const readAt = Math.floor(Date.now() / 1000);
  const walk = async (url: string, key: string, filter: NostrFilter, streamOf: (pk: string) => GroupKey | undefined, chOf: (pk: string) => string | undefined) => {
    const cur = ctx.store ? await ctx.store.cursor(`${url}|${key}`, out) : undefined;
    await paged(relays, url, filter, cur !== undefined ? cur - 3600 : undefined, async (got) => {
      const opened = await openAll(got, streamOf, out, seen);
      await handle(opened, (o) => (o.streamPk ? chOf(o.streamPk) : undefined));
    });
    if (ctx.store) await ctx.store.setCursor(`${url}|${key}`, readAt, out);
  };
  const results = await Promise.allSettled(
    w.community.relays.map(async (url) => {
      if (m === "D1") {
        // Four planes at a time off each relay, as the app does.
        const queue = owed().map((l) => accessPlane(w.community, hex32(l.ch)).pk);
        const worker = async () => {
          for (let pk = queue.shift(); pk; pk = queue.shift()) {
            await walk(url, pk, { kinds: [1059], authors: [pk] }, (a) => planes.get(a)?.plane, (a) => planes.get(a)?.ch);
          }
        };
        await Promise.all(Array.from({ length: 4 }, worker));
      } else if (m === "D2") {
        const inbox = inboxOf(w.community, w.me);
        await walk(url, "inbox", { kinds: [1059], authors: [inbox.pk] }, (a) => (a === inbox.pk ? inbox : undefined), () => undefined);
      } else {
        const pks = owed().map((l) => accessPlane(w.community, hex32(l.ch)).pk);
        await walk(url, "tagged", { kinds: [1059], authors: pks, "#y": [tagOf(w.community, w.me)] }, (a) => planes.get(a)?.plane, (a) => planes.get(a)?.ch);
      }
    }),
  );
  if (results.every((r) => r.status === "rejected")) throw new Error("no relay answered");
}

/** Collect every owed key the way production retries: stored first, then attempts on the backoff and the minute. */
export async function collect(m: Mechanism, ctx: ReadCtx): Promise<ReadOutcome> {
  const out = newOutcome();
  const t0 = performance.now();
  if (ctx.store) {
    // What an earlier session stored is read before the network.
    const stored = await ctx.store.all(out);
    if (m === "D2") {
      for (const ch of await pickupKeyring(stored, ctx.live, ctx.world, ctx.signer, out)) out.unlockedAt.set(ch, performance.now() - t0);
    } else {
      for (const l of ctx.live) {
        const forCh = stored.filter((o) => {
          const d = parseDelivery(o);
          return d?.scopeIdHex === bytesToHex(writerScope(hex32(l.ch)));
        });
        if (await pickupWriter(forCh, l, ctx.world, ctx.signer, out)) out.unlockedAt.set(l.ch, performance.now() - t0);
      }
    }
  }
  const seen = new Set<string>();
  const schedule = [0, ...RETRY_AT_MS];
  for (let i = 0; out.unlockedAt.size < ctx.live.length; i++) {
    const at = i < schedule.length ? schedule[i] : RETRY_AT_MS.at(-1)! + (i - schedule.length + 1) * PERIODIC_MS;
    const wait = at - (performance.now() - t0);
    if (at > ctx.deadlineMs) break;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    out.attempts++;
    try {
      await attempt(m, ctx, out, t0, seen);
    } catch {
      /* the next tick reads again */
    }
    if (performance.now() - t0 > ctx.deadlineMs) break;
  }
  return out;
}
