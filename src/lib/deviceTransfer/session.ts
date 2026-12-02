/**
 * One side of a device transfer as a pure state machine (Vector's
 * `transfer/session.rs`): messages in, messages and outcomes out. The network loop
 * (`service.ts`) feeds it; the tests drive two or three by hand.
 *
 * The joiner commits to its SPAKE2 message before it sees the shower's, and the shower
 * sends its own before it sees the joiner's, so a party that knows the code still can't
 * steer the number both screens show. A third device in the room ends the session. The
 * identity travels under SPAKE2's and an ML-KEM-1024 secret together: the receiver's
 * encapsulation key rides in its sealed hello, and the sender encapsulates to it on approval.
 */

import { base64 } from "@scure/base";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { getPublicKey, nip19 } from "nostr-tools";
import { privateKeyFromSeedWords, validateWords } from "nostr-tools/nip06";

import { canonicalCode, type TransferCode } from "./code";
import {
  commitment,
  KemSeed,
  kemEncapsulate,
  kemPublicOk,
  Pake,
  SEALED,
  SessionKeys,
  transcript,
  transferRoom,
  type Dir,
} from "./crypto";
import type { DecodeResult, Msg } from "./wire";

export type Role = "sender" | "receiver";
/** Who displays the code (`shower`) and who scanned or typed it (`joiner`). */
export type Presentation = "shower" | "joiner";

/** The identity a sender hands over. Armada keeps no seed phrase, so it never sends one. */
export interface Bundle {
  nsec: string;
  seed?: string;
}

/** The largest avatar thumbnail a hello may carry. */
export const AVATAR_MAX_BYTES = 16 * 1024;

export type Failure =
  | { kind: "wrongCode" }
  | { kind: "contention" }
  /** Both devices are signed in (`sender`), or neither is (`receiver`). */
  | { kind: "roleClash"; role: Role }
  | { kind: "version" }
  | { kind: "denied" }
  /** The identity that arrived isn't the one the sender announced. */
  | { kind: "badBundle" }
  | { kind: "wrongNumber" }
  | { kind: "protocol"; detail: string }
  | { kind: "peerAborted"; reason: string };

export type Out =
  | { type: "send"; msg: Msg }
  /** The peer repeated itself: our last message was lost, send it again. */
  | { type: "resend" }
  /** The keys agree. `sas` is shown on the receiver; `sender` is the announced identity, on the receiver. */
  | { type: "matched"; sas: string; sender: string | null }
  | { type: "received"; bundle: Bundle }
  | { type: "acked" }
  | { type: "failed"; failure: Failure };

export type ApproveError = { kind: "notReady" } | { kind: "wrongNumber"; triesLeft: number } | { kind: "notYours" };

interface Hello {
  role: Role;
  npub?: string;
  /** The receiver's ML-KEM-1024 encapsulation key, base64. */
  kem?: string;
  /** The sender's display name, for the new device's screen. */
  name?: string;
  /** The sender's avatar thumbnail, base64. */
  avatar?: string;
}

type Stage =
  | { s: "awaitCommit" }
  | { s: "awaitPake" }
  | { s: "awaitReveal"; hash: Uint8Array }
  | { s: "awaitHello" }
  | { s: "matched" }
  | { s: "sent" }
  | { s: "done" }
  | { s: "failed" };

const SAS_TRIES = 3;

/** The pubkey (hex) an nsec (bech32 or hex) belongs to, or null. */
function pubkeyOfSecret(nsec: string): string | null {
  try {
    if (/^[0-9a-f]{64}$/i.test(nsec)) return getPublicKey(Uint8Array.from(nsec.match(/../g)!.map((h) => parseInt(h, 16))));
    const decoded = nip19.decode(nsec);
    return decoded.type === "nsec" ? getPublicKey(decoded.data) : null;
  } catch {
    return null;
  }
}

/** The key's public half, if the nsec parses and any seed derives the same key (NIP-06, account 0). */
export function bundleIdentity(bundle: Bundle): string | null {
  const pk = pubkeyOfSecret(bundle.nsec);
  if (!pk || bundle.seed === undefined) return pk;
  try {
    if (!validateWords(bundle.seed)) return null;
    return getPublicKey(privateKeyFromSeedWords(bundle.seed)) === pk ? pk : null;
  } catch {
    return null;
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function decodeB64(s: unknown): Uint8Array | null {
  if (typeof s !== "string") return null;
  try {
    return base64.decode(s);
  } catch {
    return null;
  }
}

const clip = (s: string) => Array.from(s).slice(0, 64).join("");

export class TransferSession {
  readonly room: string;
  private peer: string | null = null;
  private pake: Pake | null;
  private readonly myPake: Uint8Array;
  private keys: SessionKeys | null = null;
  private announced: string | null = null;
  private stage: Stage;
  private seen = new Set<Msg["t"]>();
  private last: Msg | null = null;
  private sasChecked = false;
  private sasTries = 0;
  private readonly kem: KemSeed | null;
  private readonly myKemPublic: Uint8Array;
  private peerKemPublic: Uint8Array = new Uint8Array(0);
  private hybridKeys: SessionKeys | null = null;
  private faceName: string | null = null;
  private faceAvatar: Uint8Array | null = null;
  private readonly identity: string | null;

  /**
   * `me` is this device's throwaway author (hex). A sender passes the identity (hex
   * pubkey) it will hand over. The first messages to send come back in `first`.
   */
  constructor(
    readonly role: Role,
    readonly presentation: Presentation,
    code: TransferCode,
    private readonly me: string,
    identity: string | null,
  ) {
    this.pake = new Pake(canonicalCode(code));
    this.myPake = this.pake.msg;
    this.kem = role === "receiver" ? new KemSeed() : null;
    this.myKemPublic = this.kem?.publicKey ?? new Uint8Array(0);
    this.room = transferRoom(code.nameplate);
    this.identity = role === "sender" ? identity : null;
    this.stage = presentation === "shower" ? { s: "awaitCommit" } : { s: "awaitPake" };
  }

  /** What to send on start: the joiner's commitment, or nothing for the shower. */
  start(): Out[] {
    return this.presentation === "joiner" ? [this.send({ t: "commit", hash: commitment(this.myPake) })] : [];
  }

  /** Sender: the name and avatar thumbnail its hello carries, set before the hello goes out. */
  setFace(name: string | null, avatar: Uint8Array | null): void {
    if (this.role !== "sender") return;
    this.faceName = name === null ? null : clip(name);
    this.faceAvatar = avatar && avatar.length <= AVATAR_MAX_BYTES ? avatar : null;
  }

  /** Receiver: the name and avatar the sender announced. Untrusted, for display only. */
  senderFace(): { name: string | null; avatar: Uint8Array | null } {
    return this.role === "receiver" ? { name: this.faceName, avatar: this.faceAvatar } : { name: null, avatar: null };
  }

  lastSent(): Msg | null {
    return this.last;
  }

  isOver(): boolean {
    return this.stage.s === "done" || this.stage.s === "failed";
  }

  /** Keys agreed and nothing handed over yet: the approval window. */
  isMatched(): boolean {
    return this.stage.s === "matched";
  }

  /** Sender: the identity went out and the ack hasn't come back yet. */
  isSent(): boolean {
    return this.stage.s === "sent";
  }

  /** Waiting on the peer's next message, so the last one should be repeated until it comes. */
  awaitingReply(): boolean {
    return ["awaitPake", "awaitReveal", "awaitHello", "sent"].includes(this.stage.s);
  }

  /**
   * The peer message our last one answered: only a repeat of that means ours was lost.
   * Anything else repeated is the peer retrying across our reply.
   */
  private answers(): Msg["t"] | null {
    switch (this.last?.t) {
      case "pake": return "commit";
      case "reveal": return "pake";
      case "hello": return "reveal";
      case "ack": return "bundle";
      default: return null;
    }
  }

  private send(msg: Msg): Out {
    if (msg.t !== "abort") this.last = msg;
    return { type: "send", msg };
  }

  private fail(failure: Failure): Out[] {
    this.stage = { s: "failed" };
    return [{ type: "failed", failure }];
  }

  private failLoudly(failure: Failure, reason: string): Out[] {
    this.stage = { s: "failed" };
    return [{ type: "send", msg: { t: "abort", reason } }, { type: "failed", failure }];
  }

  private get myDir(): Dir {
    return this.presentation === "shower" ? "showerToJoiner" : "joinerToShower";
  }

  private get peerDir(): Dir {
    return this.presentation === "shower" ? "joinerToShower" : "showerToJoiner";
  }

  private hello(): Uint8Array {
    const hello: Hello = { role: this.role };
    if (this.identity) hello.npub = nip19.npubEncode(this.identity);
    if (this.myKemPublic.length > 0) hello.kem = base64.encode(this.myKemPublic);
    if (this.role === "sender") {
      if (this.faceName !== null) hello.name = this.faceName;
      if (this.faceAvatar) hello.avatar = base64.encode(this.faceAvatar);
    }
    return utf8ToBytes(JSON.stringify(hello));
  }

  /** Open the peer's hello and settle who is who; failure outputs, or null when accepted. */
  private acceptHello(sealed: Uint8Array): Out[] | null {
    const plain = this.keys!.open(this.peerDir, SEALED.hello, sealed);
    if (!plain) return this.failLoudly({ kind: "wrongCode" }, "code");
    let hello: Hello;
    try {
      hello = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)) as Hello;
      if (!hello || (hello.role !== "sender" && hello.role !== "receiver")) throw new Error();
    } catch {
      return this.failLoudly({ kind: "protocol", detail: "malformed hello" }, "protocol");
    }
    if (hello.role === this.role) return this.failLoudly({ kind: "roleClash", role: this.role }, "role");
    if (hello.role === "sender") {
      let pk: string | null = null;
      try {
        const decoded = typeof hello.npub === "string" ? nip19.decode(hello.npub) : null;
        if (decoded?.type === "npub") pk = decoded.data;
      } catch { /* refused below */ }
      if (!pk) return this.failLoudly({ kind: "protocol", detail: "sender without identity" }, "protocol");
      this.announced = pk;
      this.faceName = typeof hello.name === "string" ? clip(hello.name) : null;
      const avatar = decodeB64(hello.avatar);
      this.faceAvatar = avatar && avatar.length <= AVATAR_MAX_BYTES ? avatar : null;
    } else {
      const kem = decodeB64(hello.kem);
      if (!kem || !kemPublicOk(kem)) {
        return this.failLoudly({ kind: "protocol", detail: "receiver without a post-quantum key" }, "protocol");
      }
      this.peerKemPublic = kem;
    }
    return null;
  }

  private matched(): Out {
    this.stage = { s: "matched" };
    return { type: "matched", sas: this.keys!.sas, sender: this.announced };
  }

  onMessage(author: string, decoded: DecodeResult): Out[] {
    if (author === this.me) return [];
    // A receiver that has the identity still answers a repeated bundle, or the sender never hears the ack.
    if (this.stage.s === "done" && this.peer === author) {
      return decoded.ok && this.answers() === decoded.msg.t ? [{ type: "resend" }] : [];
    }
    if (this.isOver()) return [];
    if (!decoded.ok) {
      if (decoded.error === "version" && (this.peer === null || this.peer === author)) return this.fail({ kind: "version" });
      if (this.peer === author) return this.fail({ kind: "protocol", detail: "malformed message" });
      return this.failLoudly({ kind: "contention" }, "contention");
    }
    const msg = decoded.msg;

    if (this.peer !== null && this.peer !== author) return this.failLoudly({ kind: "contention" }, "contention");
    if (this.peer === null) {
      const opens = (this.stage.s === "awaitCommit" && msg.t === "commit") || (this.stage.s === "awaitPake" && msg.t === "pake");
      if (!opens) return this.failLoudly({ kind: "contention" }, "contention");
      this.peer = author;
    }

    if (msg.t === "abort") return this.fail({ kind: "peerAborted", reason: msg.reason });
    if (this.seen.has(msg.t)) return this.answers() === msg.t ? [{ type: "resend" }] : [];
    this.seen.add(msg.t);

    const stage = this.stage;
    this.stage = { s: "failed" };
    if (stage.s === "awaitCommit" && msg.t === "commit") {
      this.stage = { s: "awaitReveal", hash: msg.hash };
      return [this.send({ t: "pake", pake: this.myPake })];
    }
    if (stage.s === "awaitPake" && msg.t === "pake") {
      let shared: Uint8Array;
      try {
        shared = this.takePake().finish(msg.pake);
      } catch (e) {
        return this.failLoudly({ kind: "protocol", detail: (e as Error).message }, "protocol");
      }
      const keys = SessionKeys.derive(shared, transcript(this.room, author, this.me, msg.pake, this.myPake));
      const hello = keys.seal(this.myDir, SEALED.hello, this.hello());
      this.keys = keys;
      this.stage = { s: "awaitHello" };
      return [this.send({ t: "reveal", pake: this.myPake, hello })];
    }
    if (stage.s === "awaitReveal" && msg.t === "reveal") {
      if (!bytesEqual(commitment(msg.pake), stage.hash)) {
        return this.failLoudly({ kind: "protocol", detail: "commitment mismatch" }, "protocol");
      }
      let shared: Uint8Array;
      try {
        shared = this.takePake().finish(msg.pake);
      } catch (e) {
        return this.failLoudly({ kind: "protocol", detail: (e as Error).message }, "protocol");
      }
      this.keys = SessionKeys.derive(shared, transcript(this.room, this.me, author, this.myPake, msg.pake));
      const refused = this.acceptHello(msg.hello);
      if (refused) return refused;
      const send = this.send({ t: "hello", sealed: this.keys.seal(this.myDir, SEALED.hello, this.hello()) });
      return [send, this.matched()];
    }
    if (stage.s === "awaitHello" && msg.t === "hello") {
      const refused = this.acceptHello(msg.sealed);
      if (refused) return refused;
      return [this.matched()];
    }
    if (stage.s === "matched" && msg.t === "bundle" && this.role === "receiver") {
      const shared = this.kem!.decapsulate(msg.kem);
      if (!shared) return this.failLoudly({ kind: "protocol", detail: "malformed kem ciphertext" }, "protocol");
      const hybrid = this.keys!.hybrid(this.myKemPublic, msg.kem, shared);
      const plain = hybrid.open(this.peerDir, SEALED.bundle, msg.sealed);
      if (!plain) return this.failLoudly({ kind: "protocol", detail: "unreadable bundle" }, "protocol");
      let bundle: Bundle;
      try {
        const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)) as Record<string, unknown>;
        if (typeof parsed.nsec !== "string" || (parsed.seed != null && typeof parsed.seed !== "string")) throw new Error();
        bundle = { nsec: parsed.nsec, ...(typeof parsed.seed === "string" ? { seed: parsed.seed } : {}) };
      } catch {
        return this.failLoudly({ kind: "badBundle" }, "bundle");
      } finally {
        plain.fill(0);
      }
      const identity = bundleIdentity(bundle);
      if (identity === null || identity !== this.announced) return this.failLoudly({ kind: "badBundle" }, "bundle");
      const ack = hybrid.seal(this.myDir, SEALED.ack, new Uint8Array(0));
      this.hybridKeys = hybrid;
      this.stage = { s: "done" };
      // The account is ready before the ack goes out: a slow publish mustn't hold up sign-in.
      const send = this.send({ t: "ack", sealed: ack });
      return [{ type: "received", bundle }, send];
    }
    if (stage.s === "matched" && msg.t === "deny" && this.role === "receiver") {
      if (!this.keys!.open(this.peerDir, SEALED.deny, msg.sealed)) return this.fail({ kind: "protocol", detail: "unreadable deny" });
      return this.fail({ kind: "denied" });
    }
    if (stage.s === "sent" && msg.t === "ack") {
      if (!this.hybridKeys!.open(this.peerDir, SEALED.ack, msg.sealed)) return this.fail({ kind: "protocol", detail: "unreadable ack" });
      this.stage = { s: "done" };
      return [{ type: "acked" }];
    }
    this.stage = stage;
    return this.failLoudly({ kind: "protocol", detail: "unexpected message" }, "protocol");
  }

  private takePake(): Pake {
    const pake = this.pake!;
    this.pake = null;
    return pake;
  }

  /** Sender: check the number the user typed from the new device. Three wrong tries end it. */
  checkNumber(typed: string): ApproveError | null {
    if (this.role !== "sender" || this.stage.s !== "matched") return { kind: "notReady" };
    if (this.keys!.sasMatches(typed)) {
      this.sasChecked = true;
      return null;
    }
    this.sasTries += 1;
    if (this.sasTries >= SAS_TRIES) this.stage = { s: "failed" };
    return { kind: "wrongNumber", triesLeft: Math.max(0, SAS_TRIES - this.sasTries) };
  }

  /** Sender: hand the identity over. Once only, and only after the number checked out. */
  approve(bundle: Bundle): Out[] | ApproveError {
    if (this.role !== "sender" || this.stage.s !== "matched" || !this.sasChecked) return { kind: "notReady" };
    const identity = bundleIdentity(bundle);
    if (identity === null || identity !== this.identity) return { kind: "notYours" };
    const enc = kemEncapsulate(this.peerKemPublic);
    if (!enc) return { kind: "notReady" };
    const hybrid = this.keys!.hybrid(this.peerKemPublic, enc.cipherText, enc.sharedSecret);
    const plain = utf8ToBytes(JSON.stringify(bundle.seed === undefined ? { nsec: bundle.nsec } : { nsec: bundle.nsec, seed: bundle.seed }));
    const sealed = hybrid.seal(this.myDir, SEALED.bundle, plain);
    plain.fill(0);
    this.hybridKeys = hybrid;
    this.stage = { s: "sent" };
    return [this.send({ t: "bundle", kem: enc.cipherText, sealed })];
  }

  /** Sender: the user said no. */
  deny(): Out[] {
    if (this.role !== "sender" || this.stage.s !== "matched") return [];
    const sealed = this.keys!.seal(this.myDir, SEALED.deny, new Uint8Array(0));
    this.stage = { s: "done" };
    return [this.send({ t: "deny", sealed })];
  }

  /** The host is giving up (cancel, timeout): tell the peer so it doesn't wait. */
  abort(reason: string): Out[] {
    if (this.isOver()) return [];
    this.stage = { s: "failed" };
    return [{ type: "send", msg: { t: "abort", reason } }];
  }
}
