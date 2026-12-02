/**
 * Transfer messages as they travel in an event's content (Vector's `transfer/wire.rs`):
 * JSON with a cleartext version, so a device on another protocol version says "update"
 * rather than "wrong code".
 */

import { base64 } from "@scure/base";

export const WIRE_VERSION = 1;

export type Msg =
  /** Joiner: the hash of the SPAKE2 message it will reveal. */
  | { t: "commit"; hash: Uint8Array }
  /** Shower: its SPAKE2 message, sent before it can see the joiner's. */
  | { t: "pake"; pake: Uint8Array }
  /** Joiner: its SPAKE2 message and its sealed hello. */
  | { t: "reveal"; pake: Uint8Array; hello: Uint8Array }
  /** Shower: its sealed hello. */
  | { t: "hello"; sealed: Uint8Array }
  /** Sender: the ML-KEM ciphertext, and the identity sealed under both secrets. */
  | { t: "bundle"; kem: Uint8Array; sealed: Uint8Array }
  /** Sender: the user said no. */
  | { t: "deny"; sealed: Uint8Array }
  /** Receiver: the identity arrived and checked out. */
  | { t: "ack"; sealed: Uint8Array }
  /** Either side gave up. Unauthenticated, so it can only end a session, never steer one. */
  | { t: "abort"; reason: string };

export type DecodeResult = { ok: true; msg: Msg } | { ok: false; error: "version" | "malformed" };

interface Wire {
  v: number;
  t: string;
  h?: string;
  m?: string;
  e?: string;
  r?: string;
}

export function encodeMsg(msg: Msg): string {
  const enc = base64.encode;
  // Field order follows Vector's serde struct: v, t, h, m, e, r.
  switch (msg.t) {
    case "commit":
      return JSON.stringify({ v: WIRE_VERSION, t: msg.t, h: enc(msg.hash) });
    case "pake":
      return JSON.stringify({ v: WIRE_VERSION, t: msg.t, m: enc(msg.pake) });
    case "reveal":
      return JSON.stringify({ v: WIRE_VERSION, t: msg.t, m: enc(msg.pake), e: enc(msg.hello) });
    case "bundle":
      return JSON.stringify({ v: WIRE_VERSION, t: msg.t, m: enc(msg.kem), e: enc(msg.sealed) });
    case "hello":
    case "deny":
    case "ack":
      return JSON.stringify({ v: WIRE_VERSION, t: msg.t, e: enc(msg.sealed) });
    case "abort":
      return JSON.stringify({ v: WIRE_VERSION, t: msg.t, r: msg.reason });
  }
}

class Malformed extends Error {}

function field(value: unknown): Uint8Array {
  if (typeof value !== "string") throw new Malformed();
  try {
    return base64.decode(value);
  } catch {
    throw new Malformed();
  }
}

export function decodeMsg(content: string): DecodeResult {
  let w: Wire;
  try {
    w = JSON.parse(content) as Wire;
  } catch {
    return { ok: false, error: "malformed" };
  }
  if (!w || typeof w !== "object" || typeof w.v !== "number" || !Number.isInteger(w.v) || w.v < 0 || w.v > 255 || typeof w.t !== "string") {
    return { ok: false, error: "malformed" };
  }
  if (w.v !== WIRE_VERSION) return { ok: false, error: "version" };
  try {
    switch (w.t) {
      case "commit": {
        const hash = field(w.h);
        if (hash.length !== 32) throw new Malformed();
        return { ok: true, msg: { t: "commit", hash } };
      }
      case "pake":
        return { ok: true, msg: { t: "pake", pake: field(w.m) } };
      case "reveal":
        return { ok: true, msg: { t: "reveal", pake: field(w.m), hello: field(w.e) } };
      case "hello":
      case "deny":
      case "ack":
        return { ok: true, msg: { t: w.t, sealed: field(w.e) } };
      case "bundle":
        return { ok: true, msg: { t: "bundle", kem: field(w.m), sealed: field(w.e) } };
      case "abort":
        return { ok: true, msg: { t: "abort", reason: Array.from(typeof w.r === "string" ? w.r : "").slice(0, 64).join("") } };
      default:
        return { ok: false, error: "malformed" };
    }
  } catch {
    return { ok: false, error: "malformed" };
  }
}
