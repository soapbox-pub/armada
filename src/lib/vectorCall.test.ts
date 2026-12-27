import { afterEach, describe, expect, it, vi } from "vitest";

import { _resetDmCallBusForTests, deliverDmCallRumors, dmCallTags, mintDmCall, parseDmCall, subscribeDmCallSignals } from "@/lib/dmCall";
import { KIND_DM_CALL, KIND_DM_PEER_SIGNAL, type OpenedDm } from "@/lib/nip17/protocol";
import { parseVectorCall, vectorCallId, vectorCallTags } from "@/lib/vectorCall";

const PEER = "a".repeat(64);
const AUTHOR = "b".repeat(64);
const ADDR = "PMRGSZBCHIRC";

function opened(kind: number, tags: string[][], content = "call"): OpenedDm {
  return { rumorId: "1".repeat(64), author: AUTHOR, kind, content, tags, createdAt: 1_700_000_000, peers: [AUTHOR], wrapId: "2".repeat(64) };
}

afterEach(() => _resetDmCallBusForTests());

describe("Vector's call signals", () => {
  it("spells an offer as Vector's send_signal does", () => {
    const { callId } = mintDmCall();
    expect(vectorCallTags(PEER, callId, "offer", { nodeAddr: ADDR, decodes: ["h264", "vp8"], expiresAt: 5 })).toEqual([
      ["p", PEER],
      ["d", "vector-call"],
      ["call-id", callId.slice(0, 32)],
      ["call-signal", "offer"],
      ["call-node-addr", ADDR],
      ["call-media", "audio"],
      ["call-video", "h264,vp8"],
      ["expiration", "5"],
    ]);
  });

  it("reads one Vector sent, dropping codecs it doesn't know", () => {
    const id = "0f".repeat(16);
    expect(parseVectorCall([["d", "vector-call"], ["call-id", id], ["call-signal", "answer"], ["call-node-addr", ADDR], ["call-video", "av1, vp8"]])).toEqual({
      phase: "answer",
      callId: id,
      nodeAddr: ADDR,
      decodes: ["vp8"],
    });
  });

  it("refuses a malformed id, an unknown signal, and an offer nobody could dial", () => {
    const with_ = (id: string, signal: string) => parseVectorCall([["d", "vector-call"], ["call-id", id], ["call-signal", signal]]);
    expect(with_("no spaces", "hangup")).toBeNull();
    expect(with_("a".repeat(64), "hangup")).toBeNull();
    expect(with_("abc", "explode")).toBeNull();
    expect(with_("abc", "offer")).toBeNull();
    expect(with_("abc", "hangup")?.phase).toBe("hangup");
    expect(parseVectorCall([["d", "typing"], ["call-id", "abc"], ["call-signal", "hangup"]])).toBeNull();
  });

  it("names the Armada call it doubles only when the ids agree", () => {
    const { callId } = mintDmCall();
    expect(parseVectorCall(vectorCallTags(PEER, callId, "answer", { nodeAddr: ADDR, armadaCall: callId }))?.armadaCall).toBe(callId);
    const other = mintDmCall().callId;
    expect(parseVectorCall(vectorCallTags(PEER, callId, "answer", { nodeAddr: ADDR, armadaCall: other }))?.armadaCall).toBeUndefined();
    expect(vectorCallId("0f".repeat(16))).toBe("0f".repeat(16));
  });

  it("reaches the call bus, and leaves other kind-30078 signals alone", () => {
    const heard = vi.fn();
    subscribeDmCallSignals(heard);
    deliverDmCallRumors([opened(KIND_DM_PEER_SIGNAL, vectorCallTags(PEER, "abc", "reject"))]);
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ phase: "decline", callId: "abc", vector: true, author: AUTHOR }));
    _resetDmCallBusForTests();
    heard.mockClear();
    subscribeDmCallSignals(heard);
    deliverDmCallRumors([opened(KIND_DM_PEER_SIGNAL, [["webxdc-topic", "x"]], "peer-advertisement")]);
    expect(heard).not.toHaveBeenCalled();
  });

  it("carries the address on our own offer, which stays an offer without it", () => {
    const { secretHex, callId } = mintDmCall();
    const base = { secretHex, broker: "https://broker.example" };
    expect(parseDmCall(opened(KIND_DM_CALL, dmCallTags(PEER, callId, { ...base, nodeAddr: ADDR, decodes: ["vp8"] }), "offer"))).toMatchObject({ nodeAddr: ADDR, decodes: ["vp8"] });
    expect(parseDmCall(opened(KIND_DM_CALL, dmCallTags(PEER, callId, base), "offer"))?.nodeAddr).toBeUndefined();
  });
});
