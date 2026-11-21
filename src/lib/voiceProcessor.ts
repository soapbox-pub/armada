/**
 * The mic's Web Audio processor, as a LiveKit audio `TrackProcessor`: an
 * optional RNNoise (BSD, WASM in an AudioWorklet) noise canceller — a
 * self-hostable alternative to Krisp, whose LiveKit filter is proprietary —
 * followed by a gain stage for the user's mic volume. Assumes 48 kHz (LiveKit's
 * capture context). If the worklet or WASM fails to load, the voice still
 * publishes through the gain stage alone.
 *
 * Once attached, both stages are switched INSIDE the graph, so the processed
 * track handed to the sender stays the same and a volume drag never replaces
 * the published track mid-call.
 */

import { RnnoiseWorkletNode, loadRnnoise } from "@sapphi-red/web-noise-suppressor";
import rnnoiseWorkletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import rnnoiseWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import { LocalAudioTrack } from "livekit-client";

/** Structural copies of LiveKit's processor types (not exposed by its `exports` map). */
interface AudioProcessorOptions {
  kind: "audio";
  track: MediaStreamTrack;
  audioContext: AudioContext;
}

interface AudioTrackProcessor {
  name: string;
  init: (opts: AudioProcessorOptions) => Promise<void>;
  restart: (opts: AudioProcessorOptions) => Promise<void>;
  destroy: () => Promise<void>;
  processedTrack?: MediaStreamTrack;
}

/** RNNoise WASM, fetched once (SIMD build when supported). */
let wasmBinary: Promise<ArrayBuffer> | undefined;

function getWasmBinary(): Promise<ArrayBuffer> {
  if (!wasmBinary) {
    wasmBinary = loadRnnoise({ url: rnnoiseWasmUrl, simdUrl: rnnoiseSimdWasmUrl });
  }
  return wasmBinary;
}

import { rnnoiseSupported } from "@/lib/rnnoiseSupport";

export const MIC_PROCESSOR_NAME = "armada-mic";

/** Short enough to follow a slider, long enough not to click. */
const GAIN_RAMP_SECS = 0.015;

export interface MicProcessing {
  rnnoise: boolean;
  /** Linear gain on the outgoing voice; 1 is unchanged. */
  gain: number;
}

class MicTrackProcessor implements AudioTrackProcessor {
  name = MIC_PROCESSOR_NAME;
  processedTrack?: MediaStreamTrack;

  private audioContext?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private rnnoise?: RnnoiseWorkletNode;
  private gainNode?: GainNode;
  private destination?: MediaStreamAudioDestinationNode;
  private wantRnnoise: boolean;
  private gain: number;
  private static moduleByContext = new WeakMap<BaseAudioContext, Promise<void>>();

  constructor(opts: MicProcessing) {
    this.wantRnnoise = opts.rnnoise;
    this.gain = opts.gain;
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    await this.setup(opts);
  }

  /**
   * Rebuild the graph for a replacement track, tearing the old one down first.
   * LiveKit's `LocalTrack.restart` (unmute after a device change, track-ended
   * recovery, full-reconnect republish) passes no `audioContext`, so keep ours.
   */
  async restart(opts: AudioProcessorOptions): Promise<void> {
    const audioContext = opts.audioContext ?? this.audioContext;
    await this.teardown();
    await this.setup({ ...opts, audioContext: audioContext! });
  }

  async destroy(): Promise<void> {
    await this.teardown();
  }

  get rnnoiseActive(): boolean {
    return this.rnnoise !== undefined;
  }

  setGain(gain: number): void {
    this.gain = gain;
    const node = this.gainNode;
    const ctx = this.audioContext;
    if (!node || !ctx) return;
    if (typeof node.gain.setTargetAtTime === "function") {
      node.gain.cancelScheduledValues?.(ctx.currentTime);
      node.gain.setTargetAtTime(gain, ctx.currentTime, GAIN_RAMP_SECS);
    } else {
      node.gain.value = gain;
    }
  }

  /** Insert or remove RNNoise between the source and the gain stage, in place. */
  async setRnnoise(enabled: boolean): Promise<void> {
    this.wantRnnoise = enabled;
    const { source, gainNode, audioContext } = this;
    if (!source || !gainNode || !audioContext) return;
    if (enabled && !this.rnnoise) {
      const node = await this.createRnnoise(audioContext);
      // Torn down, rebuilt or toggled back off while the worklet loaded.
      if (!node || this.source !== source || !this.wantRnnoise || this.rnnoise) {
        node?.destroy();
        return;
      }
      source.disconnect();
      source.connect(node);
      node.connect(gainNode);
      this.rnnoise = node;
    } else if (!enabled && this.rnnoise) {
      const node = this.rnnoise;
      this.rnnoise = undefined;
      source.disconnect();
      source.connect(gainNode);
      try {
        node.disconnect();
        node.destroy();
      } catch { /* best-effort cleanup */ }
    }
  }

  private async createRnnoise(audioContext: AudioContext): Promise<RnnoiseWorkletNode | undefined> {
    if (!rnnoiseSupported()) return undefined;
    try {
      let modulePromise = MicTrackProcessor.moduleByContext.get(audioContext);
      if (!modulePromise) {
        modulePromise = audioContext.audioWorklet.addModule(rnnoiseWorkletUrl);
        MicTrackProcessor.moduleByContext.set(audioContext, modulePromise);
      }
      await modulePromise;
      const binary = await getWasmBinary();
      const node = new RnnoiseWorkletNode(audioContext, {
        maxChannels: 1,
        wasmBinary: binary,
      });
      // Mono end to end. Chromium's source node is two-channel even for a mono
      // mic, and the worklet fills only `maxChannels` and leaves the rest silent,
      // so a default graph publishes the voice in the left channel only.
      node.channelCount = 1;
      node.channelCountMode = "explicit";
      node.channelInterpretation = "speakers";
      return node;
    } catch (err) {
      console.warn("failed to enable RNNoise noise cancellation", err);
      return undefined;
    }
  }

  private async setup(opts: AudioProcessorOptions): Promise<void> {
    const audioContext = opts.audioContext;
    if (!audioContext) throw new Error("mic processor: missing AudioContext");
    this.audioContext = audioContext;

    const rnnoise = this.wantRnnoise ? await this.createRnnoise(audioContext) : undefined;

    const source = audioContext.createMediaStreamSource(new MediaStream([opts.track]));
    const gainNode = audioContext.createGain();
    gainNode.channelCount = 1;
    gainNode.channelCountMode = "explicit";
    gainNode.channelInterpretation = "speakers";
    gainNode.gain.value = this.gain;
    const destination = audioContext.createMediaStreamDestination();
    destination.channelCount = 1;

    if (rnnoise) {
      source.connect(rnnoise);
      rnnoise.connect(gainNode);
    } else {
      source.connect(gainNode);
    }
    gainNode.connect(destination);

    this.source = source;
    this.rnnoise = rnnoise;
    this.gainNode = gainNode;
    this.destination = destination;
    this.processedTrack = destination.stream.getAudioTracks()[0];
  }

  private async teardown(): Promise<void> {
    try {
      this.source?.disconnect();
      this.rnnoise?.disconnect();
      this.gainNode?.disconnect();
      this.destination?.disconnect();
      this.rnnoise?.destroy();
    } catch {
      // best-effort cleanup
    }
    this.source = undefined;
    this.rnnoise = undefined;
    this.gainNode = undefined;
    this.destination = undefined;
    this.processedTrack = undefined;
    this.audioContext = undefined;
  }
}

/** Create a fresh mic processor instance for a single mic track. */
export function createMicProcessor(opts: MicProcessing): AudioTrackProcessor & {
  setGain(gain: number): void;
  setRnnoise(enabled: boolean): Promise<void>;
} {
  return new MicTrackProcessor(opts);
}

/** Per-track queue, so overlapping syncs (a slider drag) attach one processor, not several. */
const queues = new WeakMap<LocalAudioTrack, Promise<void>>();

function enqueue(track: LocalAudioTrack, run: () => Promise<void>): Promise<void> {
  const next = (queues.get(track) ?? Promise.resolve()).then(run, run);
  queues.set(track, next);
  return next;
}

function oursOn(track: LocalAudioTrack): MicTrackProcessor | undefined {
  const current = track.getProcessor();
  return current instanceof MicTrackProcessor ? current : undefined;
}

async function attach(track: LocalAudioTrack, opts: MicProcessing): Promise<void> {
  try {
    // Cast: LiveKit's generic uses the Track.Kind enum vs our "audio" literal.
    await track.setProcessor(
      createMicProcessor(opts) as unknown as Parameters<LocalAudioTrack["setProcessor"]>[0],
    );
  } catch (err) {
    console.warn("failed to attach the mic processor", err);
  }
}

/**
 * Make a published mic track's processing match `opts` (idempotent): updated in
 * place when attached, attached when either stage is wanted, detached when
 * neither is. Failures are logged so the raw track keeps publishing.
 */
export function syncMicProcessing(
  track: LocalAudioTrack | undefined,
  opts: MicProcessing,
): Promise<void> {
  if (!(track instanceof LocalAudioTrack)) return Promise.resolve();
  return enqueue(track, async () => {
    const rnnoise = opts.rnnoise && rnnoiseSupported();
    const ours = oursOn(track);
    if (ours) {
      if (!rnnoise && opts.gain === 1) {
        try {
          await track.stopProcessor();
        } catch (err) {
          console.warn("failed to detach the mic processor", err);
        }
        return;
      }
      ours.setGain(opts.gain);
      await ours.setRnnoise(rnnoise);
    } else if (rnnoise || opts.gain !== 1) {
      await attach(track, { rnnoise, gain: opts.gain });
    }
  });
}

/**
 * Apply a mic volume to a published track live. Unlike `syncMicProcessing` it
 * never detaches, so dragging through 100% doesn't swap the published track.
 */
export function setMicGain(
  track: LocalAudioTrack | undefined,
  gain: number,
  rnnoise: boolean,
): Promise<void> {
  if (!(track instanceof LocalAudioTrack)) return Promise.resolve();
  return enqueue(track, async () => {
    const ours = oursOn(track);
    if (ours) ours.setGain(gain);
    else if (gain !== 1) await attach(track, { rnnoise: rnnoise && rnnoiseSupported(), gain });
  });
}
