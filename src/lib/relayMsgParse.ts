/**
 * Hand-written replacement for NRelay1's zod relay-message schema, which cost
 * ~0.1ms per frame on phones. Same contract exactly (accepted events carry only
 * the seven NIP-01 fields); `relayMsgParse.test.ts` checks it against `NSchema`.
 * It also takes NIP-77's two relay frames, which `VerifiedRelay` routes itself.
 */
import type { NostrEvent, NostrRelayMsg } from "@nostrify/types";

/** NIP-77's relay frames: a reconciliation message (hex), or why the relay won't reconcile. */
export type NegRelayMsg = ["NEG-MSG", string, string] | ["NEG-ERR", string, string];

type Result = { success: true; data: NostrRelayMsg } | { success: false; error: Error };

const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^(?:[0-9a-f]{2})*$/i;

const isNonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function parseEvent(v: unknown): NostrEvent | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const e = v as Record<string, unknown>;
  const { id, kind, pubkey, tags, content, created_at, sig } = e;
  if (typeof id !== "string" || !HEX64.test(id)) return undefined;
  if (!isNonNegInt(kind) || kind > 65535) return undefined;
  if (typeof pubkey !== "string" || !HEX64.test(pubkey)) return undefined;
  if (!Array.isArray(tags)) return undefined;
  for (const tag of tags) {
    if (!Array.isArray(tag)) return undefined;
    for (const item of tag) if (typeof item !== "string") return undefined;
  }
  if (typeof content !== "string") return undefined;
  if (!isNonNegInt(created_at)) return undefined;
  if (typeof sig !== "string") return undefined;
  return { id, kind, pubkey, tags: tags as string[][], content, created_at, sig };
}

function parseMsg(m: unknown): NostrRelayMsg | NegRelayMsg | undefined {
  if (!Array.isArray(m) || m.length === 0) return undefined;
  switch (m[0]) {
    case "NEG-MSG":
      return m.length === 3 && typeof m[1] === "string" && typeof m[2] === "string" && HEX.test(m[2]) ? ["NEG-MSG", m[1], m[2]] : undefined;
    case "NEG-ERR":
      return m.length === 3 && typeof m[1] === "string" && typeof m[2] === "string" ? ["NEG-ERR", m[1], m[2]] : undefined;
    case "EVENT": {
      if (m.length !== 3 || typeof m[1] !== "string") return undefined;
      const event = parseEvent(m[2]);
      return event && ["EVENT", m[1], event];
    }
    case "OK":
      if (m.length !== 4 || typeof m[1] !== "string" || !HEX64.test(m[1])) return undefined;
      if (typeof m[2] !== "boolean" || typeof m[3] !== "string") return undefined;
      return ["OK", m[1], m[2], m[3]];
    case "EOSE":
      return m.length === 2 && typeof m[1] === "string" ? ["EOSE", m[1]] : undefined;
    case "NOTICE":
      return m.length === 2 && typeof m[1] === "string" ? ["NOTICE", m[1]] : undefined;
    case "CLOSED":
      return m.length === 3 && typeof m[1] === "string" && typeof m[2] === "string"
        ? ["CLOSED", m[1], m[2]]
        : undefined;
    case "AUTH":
      return m.length === 2 && typeof m[1] === "string" ? ["AUTH", m[1]] : undefined;
    case "COUNT": {
      if (m.length !== 3 || typeof m[1] !== "string") return undefined;
      const body = m[2];
      if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
      const { count, approximate } = body as Record<string, unknown>;
      if (!isNonNegInt(count)) return undefined;
      if (approximate !== undefined && typeof approximate !== "boolean") return undefined;
      return ["COUNT", m[1], approximate === undefined ? { count } : { count, approximate }];
    }
    default:
      return undefined;
  }
}

/** `NRelay1.msgSchema`'s surface: `safeParse` over the raw frame text. */
export const relayMsgSchema = {
  safeParse(data: unknown): Result {
    if (typeof data !== "string") return { success: false, error: new Error("not a string") };
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error : new Error(String(error)) };
    }
    const msg = parseMsg(json);
    // A NIP-77 frame rides NRelay1's message type to `VerifiedRelay.receive`, which takes it first.
    return msg ? { success: true, data: msg as NostrRelayMsg } : { success: false, error: new Error("not a relay message") };
  },
};
