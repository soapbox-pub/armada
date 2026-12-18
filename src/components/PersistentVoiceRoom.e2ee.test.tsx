import { ExternalE2EEKeyProvider } from "livekit-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildE2eeRoom } from "./PersistentVoiceRoom";

// jsdom has no AudioWorkletNode for the noise-suppression worklet; nothing here uses it.
vi.mock("@/lib/voiceProcessor", () => ({ syncMicProcessing: vi.fn(), setMicGain: vi.fn() }));

class FakeWorker {
  terminated = false;
  onmessage: unknown = null;
  onerror: unknown = null;
  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  terminate() {
    this.terminated = true;
  }
}

describe("buildE2eeRoom", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns a readable error instead of throwing where the browser has no media E2EE (Tor Browser: WebRTC off)", () => {
    const worker = vi.fn();
    vi.stubGlobal("Worker", worker);
    vi.stubGlobal("RTCRtpSender", undefined);
    vi.stubGlobal("RTCRtpScriptTransform", undefined);
    let built: ReturnType<typeof buildE2eeRoom> | undefined;
    expect(() => {
      built = buildE2eeRoom(new ExternalE2EEKeyProvider());
    }).not.toThrow();
    expect(built?.room).toBeNull();
    expect(built?.worker).toBeNull();
    expect(built?.error).toBeInstanceOf(Error);
    expect((built?.error as Error).message).toMatch(/can’t encrypt call media/);
    expect((built?.error as Error).name).not.toBe("DeviceUnsupportedError");
    // No worker is started for a room that can never be built.
    expect(worker).not.toHaveBeenCalled();
  });

  it("builds the room where script transforms exist", () => {
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("RTCRtpScriptTransform", class {});
    const built = buildE2eeRoom(new ExternalE2EEKeyProvider());
    expect(built.error).toBeUndefined();
    expect(built.room).not.toBeNull();
    expect(built.worker).toBeInstanceOf(FakeWorker);
    void built.room?.disconnect();
  });
});
