/**
 * The network side of a device transfer (Vector's `transfer/service.rs`): plain
 * sockets to the rendezvous relays carry one {@link TransferSession}, every event and
 * every NIP-42 AUTH signed by a throwaway key, never the account. The sender's page
 * never sees the number: the user carries it from the new device's screen.
 */

import type { NostrEvent } from "@nostrify/nostrify";
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, verifyEvent } from "nostr-tools";

import { finalizePowEvent } from "@/lib/pow";
import { nowSecs } from "@/lib/relayClock";

import { codeQr, canonicalCode, generateCode, isCodeError, parseCode, type CodeError } from "./code";
import { type ApproveError, type Bundle, type Failure, type Out, type Role, TransferSession } from "./session";
import { decodeMsg, encodeMsg, type Msg } from "./wire";

/** Ephemeral: relays pass it on without keeping it. Vector's kind, so the two apps can meet. */
export const TRANSFER_KIND = 24681;
/** How long a shown code waits for the other device. */
const CODE_WINDOW_MS = 5 * 60_000;
/** How long a matched pair waits for the user to approve. */
const APPROVAL_WINDOW_MS = 10 * 60_000;
/** How long a receiver stays to answer a repeated bundle after it has the identity. */
const LINGER_MS = 20_000;
/** How long a sender waits for the ack before reporting it sent anyway. */
const SENT_WAIT_MS = 30_000;
/** Gaps between repeats of a message the peer hasn't answered. */
const BACKOFF_MS = [3_000, 6_000, 12_000, 15_000];
/** Events older than the session by more than this are someone else's. */
const STALE_SECS = 120;
/** How long the relays get to answer the subscription before the transfer gives up starting. */
const READY_MS = 8_000;
/** No publish reaching any relay for this long ends the transfer. */
const GIVE_UP_MS = 30_000;
/** How long a received identity waits for its sign-in before it's wiped. */
const RECEIVED_TTL_MS = 10 * 60_000;

export type TransferError =
  | { kind: "unreachable" }
  | { kind: "connectionLost" }
  | { kind: "expired"; matched: boolean }
  | { kind: "failure"; failure: Failure };

export type TransferState =
  /** Shower: the code is up. Joiner: waiting for the device showing the code. */
  | { stage: "waiting" }
  /** Receiver: the keys agree; show `sas` for the user to type on the other device. */
  | { stage: "match"; sas: string; sender: string; name: string | null; avatar: string | null }
  /** Sender: the keys agree; ask for the number from the new device. */
  | { stage: "approve" }
  | { stage: "sending" }
  /** Sender: done. `unconfirmed` when no ack came back (it most likely arrived anyway). */
  | { stage: "sent"; unconfirmed: boolean }
  /** Receiver: the identity arrived; take it with {@link TransferHandle.received}. */
  | { stage: "received"; sender: string; name: string | null }
  | { stage: "error"; error: TransferError };

export interface TransferHandle {
  /** The code to display, when this device shows it. */
  code: string | null;
  qr: string | null;
  /** Sender: is this the number on the new device's screen? */
  checkNumber(typed: string): ApproveError | null;
  /** Sender: hand the identity over, after the number checked out. */
  approve(bundle: Bundle): ApproveError | null;
  deny(): void;
  /** Stop, telling the other device, and forget anything received. */
  cancel(): void;
  /** Receiver: the identity that arrived, held until {@link forgetReceived} or its TTL. */
  received(): Bundle | null;
  forgetReceived(): void;
}

export interface StartOptions {
  role: Role;
  /** With a typed code this device joins it; without, it shows a new one. */
  typed?: string;
  /** Sender: the hex pubkey it will hand over, and the name its hello shows. */
  identity?: string;
  name?: string | null;
  relays: string[];
  onState: (state: TransferState) => void;
}

/** A start that couldn't begin: the code didn't parse, or no relay answered. */
export class TransferStartError extends Error {
  constructor(readonly reason: CodeError | { kind: "unreachable" } | { kind: "noIdentity" }) {
    super(reason.kind);
  }
}

type RelayMsg = [string, ...unknown[]];

/** One relay socket that redials with backoff and re-subscribes, live only after a fresh EOSE. */
class RelayLink {
  private ws?: WebSocket;
  private attempt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  live = false;

  constructor(
    readonly url: string,
    private readonly subId: string,
    private readonly filter: object,
    private readonly sk: Uint8Array,
    private readonly onEvent: (url: string, event: NostrEvent) => void,
    private readonly onOk: (id: string, ok: boolean) => void,
    private readonly onLive: () => void,
  ) {
    this.connect();
  }

  private connect(): void {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.redial();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.req();
    };
    ws.onmessage = (e) => {
      if (typeof e.data === "string") this.route(e.data);
    };
    ws.onclose = () => {
      this.live = false;
      this.redial();
    };
  }

  private req(): void {
    this.sendFrame(["REQ", this.subId, this.filter]);
  }

  private route(data: string): void {
    let msg: RelayMsg;
    try {
      msg = JSON.parse(data) as RelayMsg;
    } catch {
      return;
    }
    if (!Array.isArray(msg)) return;
    switch (msg[0]) {
      case "EVENT":
        if (msg[1] === this.subId && msg[2] && typeof msg[2] === "object") this.onEvent(this.url, msg[2] as NostrEvent);
        return;
      case "EOSE":
        if (msg[1] === this.subId && !this.live) {
          this.live = true;
          this.onLive();
        }
        return;
      case "OK":
        if (typeof msg[1] === "string") this.onOk(msg[1], msg[2] === true);
        return;
      case "AUTH": {
        // Signed by the throwaway key, so a relay that gates on AUTH learns nothing about the account.
        if (typeof msg[1] !== "string") return;
        const auth = finalizeEvent({
          kind: 22242,
          created_at: nowSecs(),
          tags: [["relay", this.url], ["challenge", msg[1]]],
          content: "",
        }, this.sk);
        this.sendFrame(["AUTH", auth]);
        // A REQ refused before AUTH is asked again once the relay knows us.
        setTimeout(() => this.req(), 500);
        return;
      }
    }
  }

  private redial(): void {
    if (this.stopped || this.timer) return;
    const wait = Math.min(1000 * 2 ** Math.min(this.attempt++, 3), 10_000);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.connect();
    }, wait);
  }

  sendFrame(frame: unknown[]): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    try {
      this.sendFrame(["CLOSE", this.subId]);
      this.ws?.close();
    } catch { /* ignore */ }
  }
}

/** The sender's announced avatar as a data URL, for raster formats only. */
function avatarDataUrl(bytes: Uint8Array | null): string | null {
  if (!bytes || bytes.length < 4) return null;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (!jpeg && !png) return null;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `data:image/${jpeg ? "jpeg" : "png"};base64,${btoa(binary)}`;
}

/**
 * Begin a transfer. Resolves once a relay is listening, with the code to display when
 * this device shows it; progress arrives through `onState`.
 */
export async function startTransfer(opts: StartOptions): Promise<TransferHandle> {
  let code;
  if (opts.typed !== undefined) {
    const parsed = parseCode(opts.typed);
    if (isCodeError(parsed)) throw new TransferStartError(parsed);
    code = parsed;
  } else {
    code = generateCode();
  }
  if (opts.role === "sender" && !opts.identity) throw new TransferStartError({ kind: "noIdentity" });

  const sk = generateSecretKey();
  const me = getPublicKey(sk);
  const session = new TransferSession(opts.role, opts.typed !== undefined ? "joiner" : "shower", code, me, opts.identity ?? null);
  if (opts.role === "sender") session.setFace(opts.name ?? null, null);
  const room = session.room;
  const began = nowSecs();

  let ended = false;
  let deadline = Date.now() + CODE_WINDOW_MS;
  let backoff = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let failingSince: number | undefined;
  let announced: string | null = null;
  let received: Bundle | null = null;
  let receivedTimer: ReturnType<typeof setTimeout> | undefined;
  const seen = new Set<string>();
  const pendingOk = new Map<string, ReturnType<typeof setTimeout>>();
  let publishChain = Promise.resolve();
  let markReady: (() => void) | undefined;

  const emit = (state: TransferState) => {
    if (!ended || state.stage === "error" || state.stage === "sent") opts.onState(state);
  };

  const onEvent = (url: string, event: NostrEvent) => {
    if (ended || seen.has(event.id)) return;
    const link = links.find((l) => l.url === url);
    const fresh = event.created_at + STALE_SECS >= began;
    const ours = event.kind === TRANSFER_KIND && event.tags.some(([n, v]) => n === "p" && v === room);
    // A relay replaying what it kept still counts for events from this session's lifetime.
    const replayOk = event.created_at >= began;
    if (!((link?.live || replayOk) && fresh && ours)) return;
    if (!verifyEvent(event)) return;
    seen.add(event.id);
    dispatch(session.onMessage(event.pubkey, decodeMsg(event.content)));
  };

  const onOk = (id: string, ok: boolean) => {
    if (!ok || !pendingOk.has(id)) return;
    clearTimeout(pendingOk.get(id));
    pendingOk.delete(id);
    failingSince = undefined;
  };

  const subId = `xfer-${me.slice(0, 12)}`;
  const filter = { kinds: [TRANSFER_KIND], "#p": [room], since: began - STALE_SECS };
  const links = opts.relays.map((url) => new RelayLink(url, subId, filter, sk, onEvent, onOk, () => markReady?.()));

  const shutdown = () => {
    ended = true;
    clearTimeout(retryTimer);
    clearTimeout(deadlineTimer);
    for (const t of pendingOk.values()) clearTimeout(t);
    pendingOk.clear();
    // Let the last frames (an abort, an ack) leave before the sockets close.
    setTimeout(() => {
      for (const l of links) l.stop();
    }, 1500);
  };

  const fail = (error: TransferError) => {
    if (ended) return;
    emit({ stage: "error", error });
    shutdown();
  };

  /** Publish `msg`, signed fresh each time: relays refuse a repeat of an old event. */
  const publish = (msg: Msg) => {
    publishChain = publishChain.then(async () => {
      const event = await finalizePowEvent({
        kind: TRANSFER_KIND,
        created_at: nowSecs(),
        tags: [["p", room]],
        content: encodeMsg(msg),
      }, sk);
      const sent = links.filter((l) => l.sendFrame(["EVENT", event])).length;
      if (sent === 0) {
        failingSince ??= Date.now();
        return;
      }
      pendingOk.set(event.id, setTimeout(() => {
        pendingOk.delete(event.id);
        failingSince ??= Date.now();
      }, 10_000));
    }).catch(() => { /* a failed mine or sign surfaces as the connection check */ });
  };

  const scheduleRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    if (ended || !session.awaitingReply()) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (ended) return;
      if (failingSince !== undefined && Date.now() - failingSince > GIVE_UP_MS) {
        fail({ kind: "connectionLost" });
        return;
      }
      const last = session.lastSent();
      if (session.awaitingReply() && last) publish(last);
      backoff += 1;
      scheduleRetry();
    }, BACKOFF_MS[Math.min(backoff, BACKOFF_MS.length - 1)]);
  };

  const setDeadline = (ms: number) => {
    deadline = Date.now() + ms;
    clearTimeout(deadlineTimer);
    deadlineTimer = setTimeout(onDeadline, ms);
  };

  const onDeadline = () => {
    if (ended || Date.now() < deadline) return;
    const lingering = received !== null || session.isOver();
    if (opts.role === "receiver" && lingering) {
      shutdown();
    } else if (opts.role === "sender" && session.isSent()) {
      emit({ stage: "sent", unconfirmed: true });
      shutdown();
    } else {
      const matched = session.isMatched();
      for (const o of session.abort("timeout")) if (o.type === "send") publish(o.msg);
      fail({ kind: "expired", matched });
    }
  };

  function dispatch(outs: Out[]): void {
    let linger = false;
    for (const out of outs) {
      switch (out.type) {
        case "send":
          publish(out.msg);
          backoff = 0;
          break;
        case "resend": {
          const last = session.lastSent();
          if (last) publish(last);
          break;
        }
        case "matched":
          setDeadline(APPROVAL_WINDOW_MS);
          announced = out.sender;
          if (opts.role === "receiver") {
            const face = session.senderFace();
            emit({ stage: "match", sas: out.sas, sender: nip19.npubEncode(out.sender!), name: face.name, avatar: avatarDataUrl(face.avatar) });
          } else {
            emit({ stage: "approve" });
          }
          break;
        case "received":
          received = out.bundle;
          receivedTimer = setTimeout(() => { received = null; }, RECEIVED_TTL_MS);
          emit({ stage: "received", sender: nip19.npubEncode(announced!), name: session.senderFace().name });
          linger = true;
          break;
        case "acked":
          emit({ stage: "sent", unconfirmed: false });
          shutdown();
          break;
        case "failed":
          fail({ kind: "failure", failure: out.failure });
          break;
      }
    }
    if (linger) setDeadline(LINGER_MS);
    scheduleRetry();
  }

  // Only once a relay has replayed what it kept is it trusted to be live.
  const ready = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), READY_MS);
    markReady = () => {
      clearTimeout(timer);
      markReady = undefined;
      resolve(true);
    };
  });
  if (!ready) {
    ended = true;
    for (const l of links) l.stop();
    throw new TransferStartError({ kind: "unreachable" });
  }

  setDeadline(CODE_WINDOW_MS);
  emit({ stage: "waiting" });
  dispatch(session.start());

  const shown = opts.typed === undefined;
  return {
    code: shown ? canonicalCode(code) : null,
    qr: shown ? codeQr(code) : null,
    checkNumber(typed) {
      if (ended || opts.role !== "sender") return { kind: "notReady" };
      const result = session.checkNumber(typed);
      if (session.isOver()) {
        publish({ t: "abort", reason: "number" });
        fail({ kind: "failure", failure: { kind: "wrongNumber" } });
      }
      return result;
    },
    approve(bundle) {
      if (ended) return { kind: "notReady" };
      const result = session.approve(bundle);
      if (!Array.isArray(result)) return result;
      emit({ stage: "sending" });
      dispatch(result);
      setDeadline(SENT_WAIT_MS);
      return null;
    },
    deny() {
      if (ended) return;
      const outs = session.deny();
      dispatch(outs);
      // Nothing answers a denial, so it goes out twice rather than leave the receiver waiting.
      const last = session.lastSent();
      if (last) setTimeout(() => publish(last), 1500);
      ended = true;
      clearTimeout(retryTimer);
      clearTimeout(deadlineTimer);
      setTimeout(() => {
        for (const l of links) l.stop();
      }, 3000);
    },
    cancel() {
      received = null;
      clearTimeout(receivedTimer);
      // A receiver that has the key stays to its linger deadline, answering a repeated bundle.
      if (ended || (opts.role === "receiver" && session.isOver())) return;
      for (const o of session.abort("cancel")) if (o.type === "send") publish(o.msg);
      shutdown();
    },
    received: () => received,
    forgetReceived() {
      received = null;
      clearTimeout(receivedTimer);
    },
  };
}
