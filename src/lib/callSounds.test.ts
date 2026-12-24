// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const platform = { current: "web" };
vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => platform.current } }));

class FakeContext {
  static made: unknown[] = [];
  state = "running";
  currentTime = 0;
  destination = {};
  constructor(options?: AudioContextOptions) {
    FakeContext.made.push(options);
  }
  createOscillator() {
    return { type: "", frequency: { value: 0 }, connect: (n: unknown) => n, start() {}, stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, linearRampToValueAtTime(_v: number) {} }, connect: (n: unknown) => n };
  }
}

async function contextOptionsOn(name: string) {
  platform.current = name;
  FakeContext.made = [];
  vi.resetModules();
  vi.stubGlobal("AudioContext", FakeContext);
  const { playJoinSound } = await import("./callSounds");
  playJoinSound();
  return FakeContext.made;
}

describe("call sounds' AudioContext", () => {
  afterEach(() => vi.unstubAllGlobals());

  // A shared interactive stream opened by the ring would pin the call's audio to the media stream.
  it("takes the high-latency stream on Android, apart from the call's", async () => {
    expect(await contextOptionsOn("android")).toEqual([{ latencyHint: "playback" }]);
  });

  it("keeps the browser default elsewhere", async () => {
    expect(await contextOptionsOn("web")).toEqual([undefined]);
    expect(await contextOptionsOn("ios")).toEqual([undefined]);
  });
});

describe("join/leave sound settings", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  async function peaksOf(play: "playJoinSound" | "playLeaveSound") {
    platform.current = "web";
    vi.resetModules();
    const peaks: number[] = [];
    class Recording extends FakeContext {
      createGain() {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime: (v: number) => { if (v > 0) peaks.push(v); } },
          connect: (n: unknown) => n,
        };
      }
    }
    vi.stubGlobal("AudioContext", Recording);
    const mod = await import("./callSounds");
    mod[play]();
    return { peaks, mod };
  }

  it("plays at the chirps' own level by default", async () => {
    const { peaks } = await peaksOf("playJoinSound");
    expect(peaks).toEqual([0.12, 0.12]);
  });

  it("scales the chirps by the stored volume", async () => {
    localStorage.setItem("armada:call-sounds", JSON.stringify({ joinLeave: true, volume: 0.5 }));
    const { peaks } = await peaksOf("playLeaveSound");
    expect(peaks).toEqual([0.05, 0.05]);
  });

  it("plays nothing when turned off or at zero volume", async () => {
    localStorage.setItem("armada:call-sounds", JSON.stringify({ joinLeave: false, volume: 1 }));
    expect((await peaksOf("playJoinSound")).peaks).toEqual([]);
    localStorage.setItem("armada:call-sounds", JSON.stringify({ joinLeave: true, volume: 0 }));
    expect((await peaksOf("playLeaveSound")).peaks).toEqual([]);
  });

  it("normalizes what it saves", async () => {
    const { mod } = await peaksOf("playJoinSound");
    expect(mod.saveCallSoundSettings({ joinLeave: true, volume: 3 })).toEqual({ joinLeave: true, volume: 1 });
    localStorage.setItem("armada:call-sounds", "{not json");
    expect(mod.loadCallSoundSettings()).toEqual({ joinLeave: true, volume: 1 });
  });
});
