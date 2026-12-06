/**
 * One relay connection's REQ queue. Relays answer a connection's REQs in order,
 * events and all (measured on ditto-relay, strfry and magnitude), and read a CLOSE
 * only once what is ahead of it is served. A boot burst put ~60 REQs on one socket:
 * past `max_subscriptions` (20 on ditto-relay and strfry) the rest were refused, and
 * the open Channel's page waited behind every page sent before it.
 *
 * So at most {@link REQ_WINDOW} unanswered REQs are on the shared connection, and the
 * rest wait here, where one closed before its turn is dropped unseen. A read naming
 * only what is on screen (`hotAuthors.ts`) goes first, and while the connection is
 * busy it goes on a connection of its own (`hotLane.ts`). One answered with EOSE (a
 * live subscription) holds no slot.
 */
import type { NostrClientREQ, NostrEvent, NostrFilter, NostrRelayMsg } from "@nostrify/types";
import { matchFilter } from "nostr-tools";

import { isHotRead } from "@/lib/hotAuthors";

/**
 * Unanswered REQs on the shared connection. Enough to keep a round trip's worth in
 * flight however slow the link, and with the few live subscriptions, under the
 * 20 subscriptions ditto-relay and strfry allow.
 */
export const REQ_WINDOW = 16;
/**
 * A REQ unanswered this long stops holding a slot (one the relay dropped, or never ends).
 * Not sooner for silence: on a phone a socket can hear nothing for minutes while its
 * answers are still coming, and each slot let go there put one more REQ past the relay's
 * subscription cap.
 */
export const REQ_STALL_MS = 120_000;
/**
 * Unanswered REQs on the shared connection whose answer may be megabytes (a filter's
 * `limit` of {@link BULK_LIMIT} or more: a plane's whole-read page, a sweep). A smaller
 * read is never queued behind them here, and on the relay waits behind at most these:
 * held to the window, a member's key read waited minutes behind sixteen pages of large
 * deliveries on a phone.
 */
export const REQ_BULK_WINDOW = 4;
const BULK_LIMIT = 200;
const isBulk = (filters: readonly NostrFilter[]) => filters.some((f) => (f.limit ?? 0) >= BULK_LIMIT);

/** How long a hot read waits on the shared connection with nothing back before a lane that opens late takes it too: a fresh one is answered there soonest. */
export const LANE_MOVE_MS = 3_000;

/**
 * How long a hot read holds bulk reads back: until its first event arrives, at most
 * {@link HOT_FIRST_MS} (one the relay is silent on holds nothing); then while events keep
 * coming, {@link HOT_IDLE_MS} past the last, {@link HOT_HOLD_MS} in all; and
 * {@link HOT_GRACE_MS} once answered, as the open room's walk asks its next page then.
 * On a phone's link a page of keys streams for a minute or more.
 */
export const HOT_FIRST_MS = 10_000;
export const HOT_IDLE_MS = 15_000;
export const HOT_HOLD_MS = 180_000;
export const HOT_GRACE_MS = 1_500;
/** How long a bulk read waits behind hot reads, at most. */
export const BULK_YIELD_MS = 120_000;

/**
 * The hold hot reads put on bulk reads, across every connection: a phone's link is shared
 * by every relay, and pages of megabytes sent while the open room's read was out took most
 * of it (11 MB against its 3.5 MB on LTE). While a hot read is out anywhere, a bulk read
 * waits to be sent; what is already on the wire is not called back.
 */
export class HotHold {
  private readonly reads = new Map<object, { sentAt: number; heardAt?: number; answeredAt?: number }>();
  private readonly waiting = new Set<{ wake(): void }>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  sent(read: object, now: number): void {
    this.reads.set(read, { sentAt: now });
  }

  /** An event of `read` arrived. */
  heard(read: object, now: number): void {
    const h = this.reads.get(read);
    if (h && h.answeredAt === undefined) h.heardAt = now;
  }

  /** `read` was answered, closed or dropped. */
  done(read: object, now: number): void {
    const h = this.reads.get(read);
    if (!h || h.answeredAt !== undefined) return;
    h.answeredAt = now;
    this.arm(HOT_GRACE_MS);
  }

  /** When the hold ends: 0 when there is none. */
  ends(now: number): number {
    let end = 0;
    for (const [read, h] of this.reads) {
      const at =
        h.answeredAt !== undefined
          ? h.answeredAt + HOT_GRACE_MS
          : h.heardAt !== undefined
            ? Math.min(h.heardAt + HOT_IDLE_MS, h.sentAt + HOT_HOLD_MS)
            : h.sentAt + HOT_FIRST_MS;
      if (at <= now) this.reads.delete(read);
      else end = Math.max(end, at);
    }
    return end;
  }

  /** `who` holds a bulk read back: woken once the hold may have ended. */
  wait(who: { wake(): void }): void {
    this.waiting.add(who);
  }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const waiting = [...this.waiting];
      this.waiting.clear();
      for (const who of waiting) who.wake();
    }, ms);
  }
}

const linkHold = new HotHold();

/**
 * What one filter's answer has brought so far. A reconnect makes NRelay1 send the REQ
 * again, and a relay answers it from the top: on a phone, where a socket drops every
 * couple of minutes mid-answer, a page of large wraps was downloaded again and again and
 * never finished. Its re-send asks only for the rest.
 */
interface FilterProgress {
  /** Events of the filter received. */
  n: number;
  /** The oldest `created_at` among them, and how many share it. */
  oldest: number;
  atOldest: number;
  /** For an `ids` filter, the ids received. */
  ids?: Set<string>;
  /** Not newest-first (NIP-01): the rest can't be asked for by `until`. */
  unordered?: boolean;
}

interface QueuedReq {
  /** As the caller sent it. */
  msg: NostrClientREQ;
  /** What goes on the wire for a re-send: `msg` less what has already arrived. */
  wire?: NostrClientREQ;
  /** Per filter of `msg`, from the first send on. */
  got?: FilterProgress[];
  /** Arrival order, kept across a re-send. */
  seq: number;
  /** On the wire now. */
  sent: boolean;
  /** Where its CLOSE is owed, once it has been sent. */
  owed?: "main" | "lane";
  /** Its answer may be megabytes ({@link REQ_BULK_WINDOW}). */
  bulk: boolean;
  /** EOSE seen: a live subscription, holding no slot. */
  answered: boolean;
  /** When it was sent. */
  sentAt: number;
  /** When it was first asked for. */
  queuedAt: number;
  /** Sent as a hot read: it holds bulk reads back until answered ({@link HotHold}). */
  hot?: boolean;
}

export interface ReqSchedulerOpts {
  hot?: (filters: readonly NostrFilter[]) => boolean;
  /** Sends a hot read on its own connection; `false` when there is none to send it on. */
  lane?: (msg: NostrClientREQ) => boolean;
  now?: () => number;
  window?: number;
  bulkWindow?: number;
  stallMs?: number;
  hold?: HotHold;
}

export class ReqScheduler {
  private readonly reqs = new Map<string, QueuedReq>();
  private seq = 0;
  private pumpQueued = false;
  private stallTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly hot: (filters: readonly NostrFilter[]) => boolean;
  private readonly lane: (msg: NostrClientREQ) => boolean;
  private readonly now: () => number;
  private readonly window: number;
  private readonly bulkWindow: number;
  private readonly stallMs: number;
  private readonly hold: HotHold;
  private readonly waker = { wake: () => this.pumpSoon() };

  constructor(
    private readonly release: (msg: NostrClientREQ) => void,
    opts: ReqSchedulerOpts = {},
  ) {
    this.hot = opts.hot ?? isHotRead;
    this.lane = opts.lane ?? (() => false);
    this.now = opts.now ?? Date.now;
    this.window = opts.window ?? REQ_WINDOW;
    this.bulkWindow = opts.bulkWindow ?? REQ_BULK_WINDOW;
    this.stallMs = opts.stallMs ?? REQ_STALL_MS;
    this.hold = opts.hold ?? linkHold;
  }

  /**
   * A REQ for the relay. A re-send of one it holds (NRelay1 re-sends every
   * subscription on reconnect, and one CLOSED for AUTH once authenticated) is new
   * to the relay, so it queues again, in its old place.
   */
  request(msg: NostrClientREQ): void {
    const prev = this.reqs.get(msg[1]);
    if (prev?.hot) this.hold.done(prev, this.now());
    // A re-send of one still unanswered asks only for what hasn't arrived.
    const got = prev && !prev.answered ? prev.got : undefined;
    const wire = got ? remainderOf(msg, got) : undefined;
    this.reqs.set(msg[1], {
      msg,
      ...(wire ? { wire } : {}),
      ...(got ? { got } : {}),
      seq: prev?.seq ?? this.seq++,
      sent: false,
      ...(prev?.owed ? { owed: prev.owed } : {}),
      bulk: isBulk(msg.slice(2) as NostrFilter[]),
      answered: false,
      sentAt: 0,
      queuedAt: prev?.queuedAt ?? this.now(),
    });
    this.pumpSoon();
  }

  /**
   * The caller closed `id`: where its CLOSE is owed, or `false` when no relay saw it.
   * An unknown id owes the shared connection, as it did before this queue.
   */
  forget(id: string): "main" | "lane" | false {
    const held = this.reqs.get(id);
    if (!held) return "main";
    this.reqs.delete(id);
    if (held.hot) this.hold.done(held, this.now());
    if (held.sent && held.owed === "main") this.pumpSoon();
    return held.owed ?? false;
  }

  /**
   * The lane opened: hot reads that have waited on the shared connection {@link LANE_MOVE_MS}
   * with nothing back go on it too, rather than wait behind everything ahead of them there.
   * Their ids, whose CLOSE the shared connection is owed; an answer from either is taken.
   */
  toLane(): string[] {
    const now = this.now();
    const moved: string[] = [];
    for (const [id, held] of this.reqs) {
      if (!held.hot || !held.sent || held.owed !== "main" || held.answered || now - held.sentAt < LANE_MOVE_MS || held.got?.some((g) => g.n > 0)) continue;
      if (!this.lane(held.wire ?? held.msg)) break;
      held.owed = "lane";
      held.sentAt = now;
      moved.push(id);
    }
    if (moved.length > 0) this.pumpSoon();
    return moved;
  }

  /** Whether `id` was sent on the lane. */
  onLane(id: string): boolean {
    return this.reqs.get(id)?.owed === "lane";
  }

  /** A read the lane couldn't serve (the relay wants AUTH, or the lane dropped): it queues for the shared connection. */
  toMain(id: string): void {
    const held = this.reqs.get(id);
    if (!held || held.owed !== "lane") return;
    held.sent = false;
    held.answered = false;
    delete held.owed;
    this.pumpSoon();
  }

  /** The relay's side: an EOSE frees a slot, and a CLOSED ends the REQ. */
  receive(msg: NostrRelayMsg): void {
    if (msg[0] === "EVENT") {
      const held = this.reqs.get(msg[1]);
      if (held && held.sent && !held.answered) {
        noteProgress(held, msg[2]);
        if (held.hot) this.hold.heard(held, this.now());
      }
    } else if (msg[0] === "EOSE") {
      const held = this.reqs.get(msg[1]);
      if (held && !held.answered) {
        held.answered = true;
        if (held.hot) this.hold.done(held, this.now());
        if (held.owed === "main") this.pumpSoon();
      }
    } else if (msg[0] === "CLOSED") {
      const held = this.reqs.get(msg[1]);
      if (held) {
        this.reqs.delete(msg[1]);
        if (held.hot) this.hold.done(held, this.now());
        if (held.owed === "main") this.pumpSoon();
      }
    }
  }

  /** REQs held back, not yet sent. */
  get waiting(): number {
    let n = 0;
    for (const held of this.reqs.values()) if (!held.sent) n++;
    return n;
  }

  /**
   * In a microtask: NRelay1 re-sends its subscriptions looping over the map a
   * release writes to, so a release inside that loop would send one twice.
   */
  private pumpSoon(): void {
    if (this.pumpQueued) return;
    this.pumpQueued = true;
    queueMicrotask(() => {
      this.pumpQueued = false;
      this.pump();
    });
  }

  private pump(): void {
    clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
    const now = this.now();
    let busy = 0;
    let bulkBusy = 0;
    let nextStall = Infinity;
    const queued: Array<{ held: QueuedReq; hot: boolean }> = [];
    for (const held of this.reqs.values()) {
      if (!held.sent) queued.push({ held, hot: this.hot(held.msg.slice(2) as NostrFilter[]) });
      else if (held.owed === "main" && !held.answered && now - held.sentAt < this.stallMs) {
        busy++;
        if (held.bulk) bulkBusy++;
        nextStall = Math.min(nextStall, held.sentAt + this.stallMs);
      }
    }
    if (queued.length === 0) return;
    queued.sort((a, b) => Number(b.hot) - Number(a.hot) || a.held.seq - b.held.seq);
    let heldBack = false;
    let holdEnds: number | undefined;
    let nextWake = nextStall;
    for (const { held, hot } of queued) {
      if (hot && busy > 0 && this.lane(held.wire ?? held.msg)) {
        held.sent = true;
        held.owed = "lane";
        held.sentAt = now;
        held.hot = true;
        this.hold.sent(held, now);
        continue;
      }
      // A hot read the connection is free for, or that has no lane, goes now regardless.
      if (!hot && busy >= this.window) {
        if (nextWake !== Infinity) this.stallTimer = setTimeout(() => this.pump(), Math.max(0, nextWake - now));
        return;
      }
      if (!hot && held.bulk) {
        // A bulk read waits for one of its few slots, and while a hot read is out anywhere;
        // what is queued behind it goes on.
        holdEnds ??= this.hold.ends(now);
        const yielding = holdEnds > now && now - held.queuedAt < BULK_YIELD_MS;
        if (bulkBusy >= this.bulkWindow || yielding) {
          heldBack = true;
          if (yielding) {
            this.hold.wait(this.waker);
            nextWake = Math.min(nextWake, holdEnds, held.queuedAt + BULK_YIELD_MS);
          }
          continue;
        }
      }
      held.sent = true;
      held.owed = "main";
      held.sentAt = now;
      if (hot) {
        held.hot = true;
        this.hold.sent(held, now);
      }
      busy++;
      if (held.bulk) bulkBusy++;
      nextStall = Math.min(nextStall, now + this.stallMs);
      nextWake = Math.min(nextWake, nextStall);
      this.release(held.wire ?? held.msg);
    }
    if (heldBack && nextWake !== Infinity) this.stallTimer = setTimeout(() => this.pump(), Math.max(0, nextWake - now));
  }
}

/** Record `event` against each filter of `held`'s REQ it answers. */
function noteProgress(held: QueuedReq, event: NostrEvent): void {
  const filters = held.msg.slice(2) as NostrFilter[];
  const got = (held.got ??= filters.map((): FilterProgress => ({ n: 0, oldest: Infinity, atOldest: 0 })));
  filters.forEach((filter, i) => {
    // What NRelay1 would drop as not asked for doesn't count toward the answer.
    if (!matchFilter(filter, event)) return;
    const g = got[i];
    if (filter.ids) (g.ids ??= new Set()).add(event.id);
    if (event.created_at > g.oldest) g.unordered = true;
    else if (event.created_at === g.oldest) g.atOldest++;
    else {
      g.oldest = event.created_at;
      g.atOldest = 1;
    }
    g.n++;
  });
}

/**
 * `msg` less what `got` says has arrived: each filter from its oldest event received on
 * (inclusive, so that second's rest still comes), its limit less what is newer, an `ids`
 * filter less the ids received. A filter whose answer is whole is left out; with none
 * left, the REQ asks for nothing, so it still ends in EOSE. Unchanged where the answer
 * wasn't newest-first, or the filter is a search.
 */
export function remainderOf(msg: NostrClientREQ, got: readonly FilterProgress[]): NostrClientREQ | undefined {
  const filters = msg.slice(2) as NostrFilter[];
  let changed = false;
  const rest = filters.flatMap((filter, i): NostrFilter[] => {
    const g = got[i];
    if (!g || g.n === 0 || g.unordered || filter.search !== undefined) return [filter];
    changed = true;
    if (filter.ids) {
      const ids = filter.ids.filter((id) => !g.ids?.has(id));
      return ids.length > 0 ? [{ ...filter, ids }] : [];
    }
    if (filter.limit !== undefined && g.n >= filter.limit) return [];
    const limit = filter.limit === undefined ? undefined : filter.limit - (g.n - g.atOldest);
    return [{ ...filter, until: Math.min(filter.until ?? Infinity, g.oldest), ...(limit !== undefined ? { limit } : {}) }];
  });
  if (!changed) return undefined;
  return ["REQ", msg[1], ...(rest.length > 0 ? rest : [{ ...filters[0], limit: 0 }])];
}

