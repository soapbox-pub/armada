/**
 * A relay whose EVENTs are verified in batches off the socket handler (and,
 * for bursts, off the main thread via verifyPool). NRelay1 otherwise verifies
 * synchronously per message (~2ms each, seconds on a cold sync).
 *
 * Order is the contract: EVENT/EOSE/CLOSED share one FIFO per relay so an EOSE
 * can't overtake a late-verified EVENT. AUTH/OK/NOTICE/COUNT dispatch
 * immediately so NIP-42 challenges aren't stuck behind a backlog.
 */

import { NRelay1, type NRelay1Opts } from "@nostrify/nostrify";
import type { NostrClientMsg, NostrClientREQ, NostrEvent, NostrFilter, NostrRelayMsg } from "@nostrify/types";
import { nip77 } from "nostr-tools";

import { relayMsgSchema, type NegRelayMsg } from "./relayMsgParse";
import { type EcVerifyBatch, idIsHash, primeHashes, verifyEventsOnce } from "./verifyCache";
import { ecVerifyBatch } from "./verifyPool";
import { HotLane } from "@/lib/hotLane";
import { ReqScheduler } from "@/lib/reqScheduler";

// Replace NRelay1's zod frame parser app-wide with the hand-written one (same verdicts).
(NRelay1 as unknown as { msgSchema: typeof relayMsgSchema }).msgSchema = relayMsgSchema;

export interface RelayInboxOpts {
  /** Events delivered without a signature check (NIP-59 wraps; decrypt re-checks — see `NostrProvider`). Their id must still be their hash. */
  skipVerify?: (event: NostrEvent) => boolean;
  /** The EC verifier for the memo's residue. Default: the worker pool. */
  ecVerify?: EcVerifyBatch;
}

/** Messages whose delivery must keep wire order relative to one another. */
function isOrdered(msg: NostrRelayMsg): boolean {
  return msg[0] === "EVENT" || msg[0] === "EOSE" || msg[0] === "CLOSED";
}

/** The ordered, batching front of a relay connection; standalone for testability. */
export class RelayInbox {
  private pending: NostrRelayMsg[] = [];
  private draining = false;
  private readonly skipVerify: (event: NostrEvent) => boolean;
  private readonly ecVerify: EcVerifyBatch;

  constructor(
    private readonly dispatch: (msg: NostrRelayMsg) => void,
    opts: RelayInboxOpts = {},
  ) {
    this.skipVerify = opts.skipVerify ?? (() => false);
    this.ecVerify = opts.ecVerify ?? ecVerifyBatch;
  }

  push(msg: NostrRelayMsg): void {
    if (!isOrdered(msg)) {
      this.deliver(msg);
      return;
    }
    this.pending.push(msg);
    if (!this.draining) void this.drain();
  }

  /** Whether anything is queued or a verify round is in flight. */
  get busy(): boolean {
    return this.draining || this.pending.length > 0;
  }

  private deliver(msg: NostrRelayMsg): void {
    try {
      this.dispatch(msg);
    } catch {
      // A listener's failure must not stall the queue.
    }
  }

  private needsVerify(msg: NostrRelayMsg): msg is ["EVENT", string, NostrEvent] {
    return msg[0] === "EVENT" && !this.skipVerify(msg[2]);
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while (this.pending.length > 0) {
        // Take everything accumulated while the previous verify was awaited.
        const batch = this.pending;
        this.pending = [];
        // From one event: socket messages arrive a task apiece, so a batch is
        // usually a single event, and this queue awaits a round regardless.
        await primeHashes(batch.flatMap((msg) => (msg[0] === "EVENT" ? [msg[2]] : [])), 1);
        const events: NostrEvent[] = [];
        for (const msg of batch) if (this.needsVerify(msg)) events.push(msg[2]);
        // Never throws: a dead verifier yields "unverified", dropping those events.
        const verdicts = events.length > 0 ? await verifyEventsOnce(events, this.ecVerify) : [];
        let k = 0;
        for (const msg of batch) {
          if (msg[0] === "EVENT") {
            if (!this.skipVerify(msg[2])) {
              if (verdicts[k++] !== true) continue;
            } else if (!idIsHash(msg[2])) {
              // A skipped event's signature proves nothing, but its id still keys
              // every dedupe and failure memo downstream: an event naming a real
              // wrap's id over junk content would shadow that wrap.
              continue;
            }
          }
          this.deliver(msg);
        }
      }
    } finally {
      this.draining = false;
    }
  }
}

export interface VerifiedRelayOpts extends Omit<NRelay1Opts, "verifyEvent">, RelayInboxOpts {}

/** How long a relay goes without a second connection after one failed, doubling to {@link LANE_REST_MAX_MS}. */
const LANE_REST_MS = 30_000;
const LANE_REST_MAX_MS = 5 * 60_000;

/** The bytes one NIP-77 message of ours may carry, well inside a relay's frame limit once hex. */
const NEG_FRAME_LIMIT = 40_000;

/** What a NIP-77 reconciliation found: what the relay holds that we lack, and what we hold that it lacks. */
/** How often a reconciliation under way checks that its connection still stands. */
const NEG_ALIVE_MS = 500;

export interface NegResult {
  /** In the order the relay's ranges named them: oldest first. */
  need: string[];
  have: string[];
}

/** `NRelay1` with its EVENT verification routed through a {@link RelayInbox}. */
export class VerifiedRelay extends NRelay1 {
  private readonly inbox: RelayInbox;
  private readonly reqs: ReqScheduler;
  private readonly laneUrl: string;
  private lane: HotLane | undefined;
  /** No second connection for this relay: it wants hot reads authenticated. */
  private laneOff = false;
  /** No second connection before this: the last one wouldn't open, or dropped with reads on it. */
  private laneRestUntil = 0;
  private laneRest = LANE_REST_MS;

  constructor(url: string, opts: VerifiedRelayOpts = {}) {
    const { skipVerify, ecVerify, ...relayOpts } = opts;
    // Replaced, not disabled: the inbox verifies before `super.receive`.
    super(url, { ...relayOpts, verifyEvent: () => true });
    this.laneUrl = url;
    this.inbox = new RelayInbox((msg) => super.receive(msg), { skipVerify, ecVerify });
    this.reqs = new ReqScheduler((req) => super.send(req), { lane: (req) => this.toLane(req) });
  }

  /** Whether the shared connection is open now. */
  connected(): boolean {
    return this.socket.readyState === WebSocket.OPEN;
  }

  /** NIP-77 reconciliations under way, by subscription id. */
  private readonly negs = new Map<string, (msg: NegRelayMsg) => void>();

  /**
   * NIP-77: reconcile `filter`'s events on this relay with `items`, this device's copy of
   * them. Rejects on the relay's `NEG-ERR` (one that can't reconcile says so, or nothing),
   * on `idleMs` without an answer, or when the connection won't open: the caller reads by pages.
   */
  async negentropy(filter: NostrFilter, items: Iterable<{ id: string; at: number }>, opts: { signal?: AbortSignal; idleMs?: number } = {}): Promise<NegResult> {
    const { signal, idleMs = 20_000 } = opts;
    const storage = new nip77.NegentropyStorageVector();
    for (const { id, at } of items) storage.insert(at, id);
    storage.seal();
    const neg = new nip77.Negentropy(storage, NEG_FRAME_LIMIT);
    await this.opened(signal, idleMs);
    const id = crypto.randomUUID();
    const send = (msg: unknown[]) => super.send(msg as unknown as NostrClientMsg);
    return new Promise<NegResult>((resolve, reject) => {
      const result: NegResult = { need: [], have: [] };
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A session dies with its connection, and nothing answers it on the next.
      const alive = setInterval(() => {
        if (!this.connected()) finish(new Error("negentropy: connection lost"));
      }, NEG_ALIVE_MS);
      const finish = (error?: unknown) => {
        clearTimeout(timer);
        clearInterval(alive);
        this.negs.delete(id);
        signal?.removeEventListener("abort", onAbort);
        if (error === undefined) resolve(result);
        else reject(error instanceof Error ? error : new Error(String(error)));
      };
      const onAbort = () => {
        send(["NEG-CLOSE", id]);
        finish(signal?.reason ?? new Error("aborted"));
      };
      const idle = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          send(["NEG-CLOSE", id]);
          finish(new Error("negentropy: no answer"));
        }, idleMs);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.negs.set(id, (msg) => {
        if (msg[0] === "NEG-ERR") return finish(new Error(`negentropy: ${msg[2]}`));
        let next: string | null;
        try {
          next = neg.reconcile(msg[2], (have) => void result.have.push(have), (need) => void result.need.push(need));
        } catch (error) {
          send(["NEG-CLOSE", id]);
          return finish(error);
        }
        if (next === null) {
          send(["NEG-CLOSE", id]);
          return finish();
        }
        idle();
        send(["NEG-MSG", id, next]);
      });
      idle();
      send(["NEG-OPEN", id, filter, neg.initiate()]);
    });
  }

  /** Once the shared connection is open, woken if an idle timeout closed it. */
  private async opened(signal: AbortSignal | undefined, ms: number): Promise<void> {
    (this as unknown as { wake(): void }).wake();
    for (const until = Date.now() + ms; !this.connected(); ) {
      if (signal?.aborted) throw signal.reason;
      if (Date.now() > until) throw new Error("negentropy: the connection didn't open");
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  protected override receive(msg: NostrRelayMsg): void {
    const neg = msg as unknown as NegRelayMsg | NostrRelayMsg;
    if (neg[0] === "NEG-MSG" || neg[0] === "NEG-ERR") {
      this.negs.get(neg[1])?.(neg);
      return;
    }
    // A relay without NIP-77 most often says so in a NOTICE, which names no subscription.
    if (msg[0] === "NOTICE" && this.negs.size > 0 && /\bNEG-|negentropy/i.test(msg[1])) {
      for (const [id, answer] of [...this.negs]) answer(["NEG-ERR", id, `notice: ${msg[1]}`]);
    }
    // A read moved to the lane takes the shared connection's answer too, but not its refusal of the CLOSE.
    if (msg[0] === "CLOSED" && this.reqs.onLane(msg[1])) return;
    this.fromRelay(msg);
  }

  private fromRelay(msg: NostrRelayMsg): void {
    // Before the inbox: an EOSE frees the queue's slot whatever is still being verified.
    this.reqs.receive(msg);
    this.inbox.push(msg);
  }

  /** Every REQ goes through the connection's queue (`reqScheduler.ts`); each CLOSE goes where its REQ went. */
  protected override send(msg: NostrClientMsg): void {
    if (msg[0] === "REQ") return this.reqs.request(msg);
    if (msg[0] === "CLOSE") {
      const owed = this.reqs.forget(msg[1]);
      if (owed === "lane") return this.lane?.close(msg[1]);
      if (!owed) return;
    }
    super.send(msg);
  }

  override async close(): Promise<void> {
    this.laneOff = true;
    this.lane?.shutdown();
    this.lane = undefined;
    await super.close();
  }

  /** A hot read on the relay's second connection (`hotLane.ts`); `false` when there is none. */
  private toLane(req: NostrClientREQ): boolean {
    if (this.laneOff || Date.now() < this.laneRestUntil) return false;
    if (this.lane && !this.lane.ready) return false;
    this.lane ??= new HotLane(this.laneUrl, {
      deliver: (msg) => this.fromRelay(msg),
      gated: (id) => {
        this.laneOff = true;
        this.reqs.toMain(id);
      },
      late: (ids) => {
        for (const id of ids) this.reqs.toMain(id);
      },
      up: () => {
        this.laneRest = LANE_REST_MS;
        for (const id of this.reqs.toLane()) super.send(["CLOSE", id]);
      },
      down: (ids, refused) => {
        // One that dropped with reads on it rests before the next, longer each time: a relay
        // closing every second connection would otherwise have each read hop to a new one.
        if (refused || ids.length > 0) {
          this.laneRestUntil = Date.now() + this.laneRest;
          this.laneRest = Math.min(this.laneRest * 2, LANE_REST_MAX_MS);
        }
        this.lane = undefined;
        for (const id of ids) this.reqs.toMain(id);
      },
    });
    this.lane.send(req);
    return true;
  }
}
