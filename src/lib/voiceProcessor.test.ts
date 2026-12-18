import { describe, expect, it, vi } from "vitest";

vi.mock("@sapphi-red/web-noise-suppressor", () => ({
  loadRnnoise: vi.fn(async () => new ArrayBuffer(8)),
  RnnoiseWorkletNode: class {
    static last: unknown;
    constructor() {
      (this.constructor as unknown as { last: unknown }).last = this;
    }
    connect() {}
    disconnect() {}
    destroy() {}
  },
}));
vi.mock("@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url", () => ({ default: "w.js" }));
vi.mock("@sapphi-red/web-noise-suppressor/rnnoise.wasm?url", () => ({ default: "r.wasm" }));
vi.mock("@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url", () => ({ default: "s.wasm" }));

class FakeMediaStream {
  constructor(public tracks: unknown[] = []) {}
  getAudioTracks() {
    return this.tracks;
  }
}
vi.stubGlobal("MediaStream", FakeMediaStream);
vi.mock("@/lib/rnnoiseSupport", () => ({ rnnoiseSupported: () => true }));

class FakeLocalAudioTrack {
  processor: unknown;
  setProcessor = vi.fn(async (p: { init: (o: unknown) => Promise<void> }) => {
    await p.init({ kind: "audio", track: {}, audioContext: fakeContext() });
    this.processor = p;
  });
  stopProcessor = vi.fn(async () => {
    this.processor = undefined;
  });
  getProcessor() {
    return this.processor;
  }
}
vi.mock("livekit-client", () => ({ LocalAudioTrack: FakeLocalAudioTrack }));

const { createMicProcessor, setMicGain, syncMicProcessing } = await import("./voiceProcessor");
const createRnnoiseProcessor = () => createMicProcessor({ rnnoise: true, gain: 1 });
const { RnnoiseWorkletNode } = await import("@sapphi-red/web-noise-suppressor");

function fakeContext() {
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  return {
    currentTime: 0,
    createGain: vi.fn(() => ({
      ...node(),
      gain: { value: 1, setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
    })),
    audioWorklet: { addModule: vi.fn(async () => {}) },
    createMediaStreamSource: vi.fn(node),
    createMediaStreamDestination: vi.fn(() => ({
      ...node(),
      stream: new FakeMediaStream([{ id: "processed" }]),
    })),
  } as unknown as AudioContext;
}

describe("RNNoise track processor", () => {
  // LiveKit's LocalTrack.restart calls processor.restart({ track, kind, element,
  // localTrack }) with no audioContext — unmute after a device change, a track
  // that ended, and a full-reconnect republish all go through it.
  it("restarts on the context it was initialized with when LiveKit omits it", async () => {
    const ctx = fakeContext();
    const processor = createRnnoiseProcessor();
    const track = { id: "mic-1" } as unknown as MediaStreamTrack;
    await processor.init({ kind: "audio", track, audioContext: ctx });

    const restarted = { id: "mic-2" } as unknown as MediaStreamTrack;
    await expect(
      processor.restart({ kind: "audio", track: restarted } as unknown as Parameters<
        typeof processor.restart
      >[0]),
    ).resolves.toBeUndefined();
    expect(processor.processedTrack).toBeDefined();
    expect(ctx.createMediaStreamSource).toHaveBeenCalledTimes(2);
  });

  it("still survives a second restart", async () => {
    const ctx = fakeContext();
    const processor = createRnnoiseProcessor();
    await processor.init({ kind: "audio", track: {} as MediaStreamTrack, audioContext: ctx });
    const opts = { kind: "audio", track: {} } as unknown as Parameters<typeof processor.restart>[0];
    await processor.restart(opts);
    await processor.restart(opts);
    expect(ctx.createMediaStreamSource).toHaveBeenCalledTimes(3);
  });

  it("runs the graph in mono so a stereo capture isn't denoised to one side", async () => {
    const ctx = fakeContext();
    await createRnnoiseProcessor().init({ kind: "audio", track: {} as MediaStreamTrack, audioContext: ctx });
    const node = (RnnoiseWorkletNode as unknown as { last: AudioNode }).last;
    expect(node).toMatchObject({ channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });
    const destination = vi.mocked(ctx.createMediaStreamDestination).mock.results[0].value;
    expect(destination.channelCount).toBe(1);
  });

  it("publishes through a gain stage set to the mic volume", async () => {
    const ctx = fakeContext();
    const processor = createMicProcessor({ rnnoise: false, gain: 1.5 });
    await processor.init({ kind: "audio", track: {} as MediaStreamTrack, audioContext: ctx });
    const gain = vi.mocked(ctx.createGain).mock.results[0].value;
    expect(gain.gain.value).toBe(1.5);
    const source = vi.mocked(ctx.createMediaStreamSource).mock.results[0].value;
    expect(source.connect).toHaveBeenCalledWith(gain);
    expect(ctx.audioWorklet.addModule).not.toHaveBeenCalled();

    const processed = processor.processedTrack;
    processor.setGain(0.5);
    expect(gain.gain.setTargetAtTime).toHaveBeenCalledWith(0.5, 0, expect.any(Number));
    expect(processor.processedTrack).toBe(processed);
  });

  it("switches RNNoise in place without changing the processed track", async () => {
    const ctx = fakeContext();
    const processor = createMicProcessor({ rnnoise: false, gain: 1 });
    await processor.init({ kind: "audio", track: {} as MediaStreamTrack, audioContext: ctx });
    const processed = processor.processedTrack;
    const source = vi.mocked(ctx.createMediaStreamSource).mock.results[0].value;
    const gain = vi.mocked(ctx.createGain).mock.results[0].value;

    await processor.setRnnoise(true);
    const node = (RnnoiseWorkletNode as unknown as { last: AudioNode }).last;
    expect(source.connect).toHaveBeenLastCalledWith(node);
    await processor.setRnnoise(false);
    expect(source.connect).toHaveBeenLastCalledWith(gain);
    expect(processor.processedTrack).toBe(processed);
    expect(ctx.createMediaStreamDestination).toHaveBeenCalledTimes(1);
  });
});

describe("mic processing sync", () => {
  const asTrack = (t: FakeLocalAudioTrack) => t as unknown as Parameters<typeof syncMicProcessing>[0];

  it("attaches only when a stage is wanted and detaches when neither is", async () => {
    const track = new FakeLocalAudioTrack();
    await syncMicProcessing(asTrack(track), { rnnoise: false, gain: 1 });
    expect(track.setProcessor).not.toHaveBeenCalled();
    await syncMicProcessing(asTrack(track), { rnnoise: false, gain: 1.2 });
    expect(track.setProcessor).toHaveBeenCalledTimes(1);
    await syncMicProcessing(asTrack(track), { rnnoise: true, gain: 1.2 });
    expect(track.setProcessor).toHaveBeenCalledTimes(1);
    await syncMicProcessing(asTrack(track), { rnnoise: false, gain: 1 });
    expect(track.stopProcessor).toHaveBeenCalledTimes(1);
  });

  it("attaches one processor for a burst of volume changes and keeps it at 100%", async () => {
    const track = new FakeLocalAudioTrack();
    await Promise.all([0.9, 0.95, 1, 1.05].map((g) => setMicGain(asTrack(track), g, false)));
    expect(track.setProcessor).toHaveBeenCalledTimes(1);
    expect(track.stopProcessor).not.toHaveBeenCalled();
    expect(track.getProcessor()).toBeDefined();
  });
});
