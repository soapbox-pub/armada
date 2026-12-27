/**
 * Vector's DM call signals (`vector-core` `calls/session.rs` `send_signal`): kind-30078 rumors
 * in ordinary gift wraps, which is all Vector subscribes to. An offer and its answer carry each
 * side's iroh address; the media then runs on `vector/call/1` (`src/lib/irohVoice/dmCall.ts`).
 */
import type { VideoCodec } from "@/concord/lib/irohVideo";
import { MAX_NODE_ADDR_CHARS } from "@/lib/webxdcRealtime";

/** Vector's `OFFER_TTL_SECS`: an offer older than this never rings there. */
export const VECTOR_OFFER_TTL_SECS = 75;

export type VectorCallPhase = "offer" | "answer" | "reject" | "hangup" | "busy" | "taken";
const PHASES: readonly string[] = ["offer", "answer", "reject", "hangup", "busy", "taken"] satisfies VectorCallPhase[];

const HEX64 = /^[0-9a-f]{64}$/;

export interface VectorCallSignal {
  phase: VectorCallPhase;
  callId: string;
  /** The sender's iroh address, as `encodeNodeAddr` spells it. */
  nodeAddr?: string;
  /** What the sender can decode; none means it takes no video. */
  decodes: VideoCodec[];
  /**
   * The Armada call this one doubles (our addition; Vector ignores the tag): its sender is an
   * Armada that can carry on over LiveKit when the peer-to-peer connection fails.
   */
  armadaCall?: string;
  /**
   * An offer from an Armada with no LiveKit room beside it (our tag too): it breaks a tie
   * when both sides dial, where Vector just answers "busy".
   */
  armada?: boolean;
}

/**
 * The id a call has on Vector: 32 hex digits. An Armada call's is the head of its own id, so a
 * signal naming either finds the same call.
 */
export function vectorCallId(callId: string): string {
  return HEX64.test(callId) ? callId.slice(0, 32) : callId;
}

export function nodeAddrOf(value: string | undefined): string | undefined {
  return value && value.length <= MAX_NODE_ADDR_CHARS ? value : undefined;
}

export function decodesOf(value: string | undefined): VideoCodec[] {
  const named = (value ?? "").split(",").map((c) => c.trim());
  return (["h264", "vp8"] as const).filter((c) => named.includes(c));
}

export function vectorCallTags(
  peer: string,
  callId: string,
  phase: VectorCallPhase,
  opts?: { nodeAddr?: string; decodes?: readonly VideoCodec[]; armadaCall?: string; armada?: boolean; expiresAt?: number },
): string[][] {
  const tags = [["p", peer], ["d", "vector-call"], ["call-id", vectorCallId(callId)], ["call-signal", phase]];
  if (opts?.nodeAddr) tags.push(["call-node-addr", opts.nodeAddr]);
  if (phase === "offer") tags.push(["call-media", "audio"]);
  if (opts?.decodes?.length) tags.push(["call-video", opts.decodes.join(",")]);
  if (opts?.armadaCall) tags.push(["call", opts.armadaCall]);
  if (opts?.armada) tags.push(["armada", "1"]);
  if (opts?.expiresAt) tags.push(["expiration", String(opts.expiresAt)]);
  return tags;
}

/** A rumor's call signal, or null when its tags are not one. */
export function parseVectorCall(tags: string[][]): VectorCallSignal | null {
  const tag = (name: string) => tags.find((t) => t[0] === name)?.[1];
  if (tag("d") !== "vector-call") return null;
  const callId = tag("call-id");
  const phase = tag("call-signal");
  // Shorter than an Armada id, so the two can't be confused.
  if (!callId || callId.length > 63 || !/^[A-Za-z0-9-]+$/.test(callId)) return null;
  if (!phase || !PHASES.includes(phase)) return null;
  const nodeAddr = nodeAddrOf(tag("call-node-addr"));
  if ((phase === "offer" || phase === "answer") && !nodeAddr) return null;
  const armadaCall = tag("call");
  return {
    phase: phase as VectorCallPhase,
    callId,
    ...(nodeAddr ? { nodeAddr } : {}),
    decodes: decodesOf(tag("call-video")),
    ...(armadaCall && HEX64.test(armadaCall) && vectorCallId(armadaCall) === callId ? { armadaCall } : {}),
    ...(tag("armada") === "1" ? { armada: true } : {}),
  };
}
