// @vitest-environment jsdom
/**
 * The Settings switch that joins Concord calls peer to peer: off by default, and only taken
 * where a peer-to-peer call can run, so the LiveKit path is untouched otherwise.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ shipped: ["https://euc1-1.relay.n0.iroh.link/"] as string[] | undefined }));

vi.mock("@/lib/realtimeTransport", () => ({
  voiceNodeBinder: async () => (h.shipped ? async () => ({}) : undefined),
  irohDefaultRelays: async () => h.shipped,
}));
vi.mock("@/lib/irohVoice/audio", () => ({ irohAudioSupported: () => true, IrohVoiceAudio: class {} }));

const { joinPeerToPeer } = await import("./useIrohVoice");
const { getPeerToPeerCalls, setPeerToPeerCalls } = await import("@/lib/voiceDevices");

describe("joining a call peer to peer by choice", () => {
  beforeEach(() => {
    localStorage.clear();
    h.shipped = ["https://euc1-1.relay.n0.iroh.link/"];
  });

  it("is off until the device turns it on", async () => {
    expect(getPeerToPeerCalls()).toBe(false);
    expect(await joinPeerToPeer([])).toBe(false);
  });

  it("joins peer to peer once turned on, and stops when turned off", async () => {
    setPeerToPeerCalls(true);
    expect(getPeerToPeerCalls()).toBe(true);
    expect(await joinPeerToPeer([])).toBe(true);
    setPeerToPeerCalls(false);
    expect(localStorage.getItem("armada:voice:peerToPeer")).toBeNull();
    expect(await joinPeerToPeer([])).toBe(false);
  });

  it("leaves the call on LiveKit where peer to peer can't run", async () => {
    setPeerToPeerCalls(true);
    h.shipped = undefined;
    expect(await joinPeerToPeer(["https://relay.community.example"])).toBe(false);
  });
});
