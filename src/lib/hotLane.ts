/**
 * A second connection to a relay, for the reads someone is waiting on (`hotAuthors.ts`).
 * A relay answers one connection in order, and on a phone's link a channel's page sits
 * behind every byte already queued on the shared socket; on a connection of its own it is
 * answered in a round trip (measured with a 500-event read ahead of it: 3.7s → 0.15s on
 * strfry, 0.6s → 0.14s on magnitude). It authenticates nothing: a read the relay asks to
 * authenticate goes to the shared connection, whose AUTH is handled, and so do the rest
 * of that relay's. Closed once idle.
 */
import type { NostrClientREQ, NostrRelayMsg } from "@nostrify/types";

import { relayMsgSchema } from "@/lib/relayMsgParse";

/** A lane with no read on it for this long closes: long enough that a mobile link's 10–20 s open isn't paid per channel visit. */
export const LANE_IDLE_MS = 60_000;
/**
 * Reads waiting this long for a lane to open go to the shared connection, and the lane goes
 * on connecting for the next ones: on a loaded mobile link a socket takes 10–20 s to open,
 * and a lane given up then left every later read queued behind the shared connection's.
 */
export const LANE_OPEN_MS = 4_000;
/** A lane not open within this long is given up. */
export const LANE_CONNECT_MS = 45_000;

export interface HotLaneHooks {
  /** A relay message for a read on the lane. */
  deliver(msg: NostrRelayMsg): void;
  /** The relay wants this read authenticated: it belongs on the shared connection. */
  gated(id: string): void;
  /** These reads waited {@link LANE_OPEN_MS} for the lane to open: they belong on the shared connection. */
  late(ids: string[]): void;
  /** The lane opened, and the reads waiting on it went out. */
  up(): void;
  /** The lane is gone with these reads on it; `refused` when it never opened. */
  down(ids: string[], refused: boolean): void;
}

type LaneSocket = Pick<WebSocket, "send" | "close"> & {
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
};

export class HotLane {
  private ws: LaneSocket | undefined;
  private opened = false;
  /** Reads on the lane, by subscription id, as their REQ frames. */
  private readonly reqs = new Map<string, string>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private openTimer: ReturnType<typeof setTimeout> | undefined;
  private connectTimer: ReturnType<typeof setTimeout> | undefined;
  /** Still connecting past {@link LANE_OPEN_MS}: it takes no reads until it opens. */
  private late = false;

  constructor(
    private readonly url: string,
    private readonly hooks: HotLaneHooks,
    private readonly connect: (url: string) => LaneSocket = (u) => new WebSocket(u),
  ) {}

  /** Whether a read sent now would go out once the lane opens, rather than be handed back. */
  get ready(): boolean {
    return !this.late;
  }

  send(msg: NostrClientREQ): void {
    const frame = JSON.stringify(msg);
    this.reqs.set(msg[1], frame);
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (!this.ws) this.open();
    else if (this.opened) this.ws.send(frame);
  }

  /** The caller closed `id`. */
  close(id: string): void {
    if (!this.reqs.delete(id)) return;
    if (this.opened) this.ws?.send(JSON.stringify(["CLOSE", id]));
    this.armIdle();
  }

  /** Close for good, with no reads handed back. */
  shutdown(): void {
    this.reqs.clear();
    this.drop();
  }

  private open(): void {
    const ws = this.connect(this.url);
    this.ws = ws;
    this.openTimer = setTimeout(() => this.slow(), LANE_OPEN_MS);
    this.connectTimer = setTimeout(() => this.fail(), LANE_CONNECT_MS);
    ws.onopen = () => {
      clearTimeout(this.openTimer);
      clearTimeout(this.connectTimer);
      this.opened = true;
      this.late = false;
      for (const frame of this.reqs.values()) ws.send(frame);
      this.armIdle();
      // After the waiting reads: what `up` moves here is sent as it arrives.
      this.hooks.up();
    };
    ws.onmessage = (ev) => this.receive(ev.data);
    ws.onclose = () => this.fail();
    ws.onerror = () => undefined;
  }

  private receive(data: unknown): void {
    const parsed = relayMsgSchema.safeParse(data);
    if (!parsed.success) return;
    const msg = parsed.data;
    if (msg[0] !== "EVENT" && msg[0] !== "EOSE" && msg[0] !== "CLOSED") return;
    // Closed by its caller meanwhile.
    if (!this.reqs.has(msg[1])) return;
    if (msg[0] === "CLOSED") {
      this.reqs.delete(msg[1]);
      this.armIdle();
      if (/^auth-required:/i.test(msg[2])) return this.hooks.gated(msg[1]);
    }
    this.hooks.deliver(msg);
  }

  /** Not open in time: what waits on it goes back, and it connects on for the next reads. */
  private slow(): void {
    this.late = true;
    const ids = [...this.reqs.keys()];
    this.reqs.clear();
    if (ids.length > 0) this.hooks.late(ids);
  }

  /** Gone, never opened or dropped: whatever was on it goes back. */
  private fail(): void {
    if (!this.ws) return;
    const refused = !this.opened;
    const ids = [...this.reqs.keys()];
    this.reqs.clear();
    this.drop();
    this.hooks.down(ids, refused);
  }

  private drop(): void {
    clearTimeout(this.openTimer);
    clearTimeout(this.connectTimer);
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    this.opened = false;
    this.late = false;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close();
    } catch {
      /* already closed */
    }
  }

  private armIdle(): void {
    if (this.reqs.size > 0 || this.idleTimer !== undefined || !this.ws) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.reqs.size === 0) this.drop();
    }, LANE_IDLE_MS);
  }
}
