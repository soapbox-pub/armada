/**
 * A DM call over iroh, on Vector's 1:1 protocol (`vector-core` `calls/session.rs`,
 * `vector-calls` `wire.rs`): the audio and video engines of a voice Channel's peer-to-peer
 * links, driven by one connection's control stream instead of presence. The caller dials the
 * address the answer names.
 */
import { packControlStream, parseStream, STREAM_FRAME, type Tracks, type VideoCodec, type VideoKind } from "@/concord/lib/irohVideo";
import { deploymentIrohRelays } from "@/concord/lib/irohVoice";
import { IrohVoiceAudio, irohAudioSupported } from "@/lib/irohVoice/audio";
import { SPEAKING_LEVEL } from "@/lib/irohVoice/peers";
import { decodableCodecs, IrohVideo } from "@/lib/irohVoice/video";
import { callNodeBinder, type CallTransport } from "@/lib/realtimeTransport";
import { decodeNodeAddr, encodeNodeAddr } from "@/lib/webxdcRealtime";

/** Vector's `CONNECT_TIMEOUT`: how long the side that answered waits to be dialled. */
export const DM_P2P_CONNECT_MS = 20_000;
/** The one peer's id in the engines. */
const PEER = "peer";
const NONE: Tracks = { camera: false, screen: false };

/** A control message (Vector `Control`); one with an unknown `t` is skipped. */
type Control = { t?: unknown; on?: unknown; audio?: unknown; camera?: unknown; screen?: unknown; kind?: unknown; codec?: unknown };

export type DmP2pEnd = "hangup" | "disconnected" | "failed";

export interface DmP2pState {
  phase: "ringing" | "connecting" | "active" | "ended";
  peerMuted: boolean;
  peerSending: Tracks;
  peerSpeaking: boolean;
  selfSpeaking: boolean;
  camera?: MediaStreamTrack;
  screen?: MediaStreamTrack;
}

/** The slices of the engines a call drives, for tests to stand in for. */
export interface DmP2pEngines {
  bind(events: {
    onOpen: () => void;
    onControl: (json: string) => void;
    onDatagram: (bytes: Uint8Array) => void;
    onStream: (bytes: Uint8Array | undefined) => void;
    onClosed: (reason: string) => void;
  }): Promise<CallTransport>;
  audio(send: (datagram: Uint8Array) => void): Pick<IrohVoiceAudio, "addPeer" | "receive" | "setTrack" | "setMuted" | "setSpeaker" | "setPeerGain" | "levelOf" | "micLevel" | "close">;
  video(links: ConstructorParameters<typeof IrohVideo>[0]): Pick<IrohVideo, "onStream" | "setSource" | "setWatched" | "remoteTrack" | "subscribe" | "close">;
  decodes(): Promise<VideoCodec[]>;
}

const ENGINES: DmP2pEngines = {
  async bind(e) {
    const [bind, relays] = await Promise.all([callNodeBinder(), deploymentIrohRelays()]);
    if (!bind || !relays?.length) throw new Error("no iroh module or relay for a peer-to-peer call");
    return bind(relays, e.onOpen, e.onControl, e.onDatagram, e.onStream, e.onClosed);
  },
  audio: (send) => new IrohVoiceAudio(send),
  video: (links) => new IrohVideo(links),
  decodes: decodableCodecs,
};

/** Whether a DM call can run peer to peer here: the module, WebCodecs Opus and a relay. */
export async function dmP2pAvailable(): Promise<boolean> {
  if (!irohAudioSupported() || !(await callNodeBinder())) return false;
  return Boolean((await deploymentIrohRelays())?.length);
}

export class DmP2pCall {
  /** Called once when the call ends other than by our own {@link close}. */
  onEnd: ((reason: DmP2pEnd) => void) | undefined;

  private state: DmP2pState = { phase: "ringing", peerMuted: false, peerSending: NONE, peerSpeaking: false, selfSpeaking: false };
  private readonly listeners = new Set<() => void>();
  private node: CallTransport | undefined;
  private opening: Promise<{ nodeAddr: string; decodes: VideoCodec[] } | null> | undefined;
  private audio: ReturnType<DmP2pEngines["audio"]> | undefined;
  private video: ReturnType<DmP2pEngines["video"]> | undefined;
  private peerDecodes: readonly VideoCodec[] = [];
  private connectTimer: ReturnType<typeof setTimeout> | undefined;
  private levelTimer: ReturnType<typeof setInterval> | undefined;
  private wasActive = false;
  // What the room sets, kept from before the engines exist.
  private micTrack: MediaStreamTrack | undefined;
  private muted = false;
  private volume = 1;
  private speaker: string | undefined;
  private sources: Partial<Record<VideoKind, MediaStreamTrack>> = {};

  constructor(private readonly engines: DmP2pEngines = ENGINES) {}

  /** Bind the endpoint; null when it can't be, or the call was closed meanwhile. */
  open(): Promise<{ nodeAddr: string; decodes: VideoCodec[] } | null> {
    this.opening ??= (async () => {
      try {
        const [node, decodes] = await Promise.all([
          this.engines.bind({
            onOpen: () => this.connected(),
            onControl: (json) => this.onControl(json),
            onDatagram: (bytes) => this.audio?.receive(PEER, bytes),
            // Vector's 1:1 frames carry no type byte: their controls have a stream of their own.
            onStream: (bytes) => this.video?.onStream(PEER, bytes && withType(bytes)),
            onClosed: (reason) => this.end(reason === "hangup" ? "hangup" : "disconnected"),
          }),
          this.engines.decodes(),
        ]);
        if (this.ended) {
          void node.close();
          return null;
        }
        this.node = node;
        return { nodeAddr: encodeNodeAddr(node.nodeAddrJson()), decodes };
      } catch (e) {
        console.warn("[dm-call] peer-to-peer calls are off here", e);
        return null;
      }
    })();
    return this.opening;
  }

  /** We answered: the caller dials us. */
  expect(callId: string, peerDecodes: readonly VideoCodec[]): void {
    if (this.ended) return;
    this.peerDecodes = peerDecodes;
    this.node?.expect(callId);
    this.update({ phase: "connecting" });
    this.connectTimer = setTimeout(() => this.end("failed"), DM_P2P_CONNECT_MS);
  }

  /** The peer answered at `nodeAddr`: dial it. */
  async dial(nodeAddr: string, callId: string, peerDecodes: readonly VideoCodec[]): Promise<void> {
    if (this.ended) return;
    this.peerDecodes = peerDecodes;
    this.update({ phase: "connecting" });
    try {
      const addr = decodeNodeAddr(nodeAddr);
      if (!addr || !this.node) throw new Error("unusable address");
      await this.node.dial(addr, callId);
    } catch (e) {
      console.warn("[dm-call] peer-to-peer connection failed", e);
      this.end("failed");
    }
  }

  /** Whether media ever ran, so the peer hears of our hang-up on the connection itself. */
  get reached(): boolean {
    return this.wasActive;
  }

  /** Whether the peer takes video at all. */
  get takesVideo(): boolean {
    return this.peerDecodes.length > 0;
  }

  setMicTrack(track: MediaStreamTrack | undefined): void {
    this.micTrack = track;
    void this.audio?.setTrack(track);
  }

  setMuted(on: boolean): void {
    if (this.muted === on) return;
    this.muted = on;
    this.audio?.setMuted(on);
    this.control({ t: "mute", on });
  }

  setVolume(volume: number): void {
    this.volume = volume;
    this.audio?.setPeerGain(PEER, true, volume);
  }

  setSpeaker(deviceId: string | undefined): void {
    this.speaker = deviceId;
    void this.audio?.setSpeaker(deviceId);
  }

  setSources(sources: Partial<Record<VideoKind, MediaStreamTrack>>): void {
    const before = this.sources;
    this.sources = sources;
    if (before.camera !== sources.camera || before.screen !== sources.screen) this.sendSources();
  }

  getState = (): DmP2pState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Leave: says goodbye on the connection, if there is one. Never calls {@link onEnd}. */
  close(): void {
    this.onEnd = undefined;
    this.end("hangup");
  }

  private get ended(): boolean {
    return this.state.phase === "ended";
  }

  private connected(): void {
    if (this.ended) return;
    clearTimeout(this.connectTimer);
    this.wasActive = true;
    const audio = (this.audio = this.engines.audio((datagram) => this.node?.send(datagram)));
    audio.addPeer(PEER);
    audio.setPeerGain(PEER, true, this.volume);
    audio.setMuted(this.muted);
    void audio.setSpeaker(this.speaker);
    void audio.setTrack(this.micTrack);
    const video = (this.video = this.engines.video({ sendStream: (_id, bytes, priority, staleMs) => this.sendVideo(bytes, priority, staleMs) }));
    video.subscribe(() => this.readTracks());
    if (this.takesVideo) {
      // Every picture goes to the peer unasked, in a codec it named.
      for (const codec of ["h264", "vp8"] as const) {
        if (!this.peerDecodes.includes(codec)) video.onStream(PEER, packControlStream({ t: "unsupported", codec }));
      }
      video.onStream(PEER, packControlStream({ t: "watch", camera: true, screen: true }));
    }
    this.update({ phase: "active" });
    if (this.muted) this.control({ t: "mute", on: true });
    if (this.sources.camera || this.sources.screen) this.sendSources();
    this.levelTimer = setInterval(() => {
      this.update({
        peerSpeaking: !this.state.peerMuted && audio.levelOf(PEER) > SPEAKING_LEVEL,
        selfSpeaking: audio.micLevel() > SPEAKING_LEVEL,
      });
    }, 200);
  }

  private sendSources(): void {
    if (!this.video || !this.takesVideo) return;
    const { camera, screen } = this.sources;
    this.control({ t: "video", camera: Boolean(camera), screen: Boolean(screen), audio: false });
    void this.video.setSource("camera", camera);
    void this.video.setSource("screen", screen);
  }

  /** The video engine's streams, as this protocol carries them: frames bare, controls on the control stream. */
  private sendVideo(bytes: Uint8Array, priority: number, staleMs: number): Promise<boolean> {
    if (!this.node) return Promise.resolve(false);
    if (bytes[0] === STREAM_FRAME) return this.node.sendStream(bytes.slice(1), priority, staleMs);
    const parsed = parseStream(bytes);
    // A peer that declared no decoders stops reading at the first video message it doesn't know.
    if (!parsed || !("control" in parsed) || !this.takesVideo) return Promise.resolve(false);
    const ctl = parsed.control;
    if (ctl.t === "key") return this.control({ t: "keyframe_request", kind: ctl.kind });
    if (ctl.t === "unsupported") return this.control({ t: "video_unsupported", codec: ctl.codec });
    return Promise.resolve(true);
  }

  private control(msg: Control): Promise<boolean> {
    if (this.state.phase !== "active" || !this.node) return Promise.resolve(false);
    return this.node.sendControl(JSON.stringify(msg)).catch(() => false);
  }

  private onControl(json: string): void {
    let msg: Control;
    try {
      msg = JSON.parse(json) as Control;
    } catch {
      return;
    }
    if (this.ended || typeof msg !== "object" || msg === null) return;
    const kind = msg.kind === "camera" || msg.kind === "screen" ? msg.kind : undefined;
    switch (msg.t) {
      case "bye":
        return this.end("hangup");
      case "mute":
        return this.update({ peerMuted: msg.on === true });
      case "video": {
        const peerSending = { camera: msg.camera === true, screen: msg.screen === true };
        this.update({ peerSending });
        this.video?.setWatched(PEER, peerSending);
        return this.readTracks();
      }
      case "keyframe_request":
        if (kind) this.video?.onStream(PEER, packControlStream({ t: "key", kind }));
        return;
      case "video_pause": {
        const on = msg.on !== true;
        this.video?.onStream(PEER, packControlStream({ t: "watch", camera: on, screen: on }));
        return;
      }
      case "video_unsupported":
        if (msg.codec === "h264" || msg.codec === "vp8") this.video?.onStream(PEER, packControlStream({ t: "unsupported", codec: msg.codec }));
        return;
    }
  }

  private readTracks(): void {
    this.update({ camera: this.video?.remoteTrack(PEER, "camera"), screen: this.video?.remoteTrack(PEER, "screen") });
  }

  private end(reason: DmP2pEnd): void {
    if (this.ended) return;
    clearTimeout(this.connectTimer);
    clearInterval(this.levelTimer);
    this.video?.close();
    void this.audio?.close();
    void this.node?.close().catch(() => undefined);
    this.update({ phase: "ended", peerSpeaking: false, selfSpeaking: false, camera: undefined, screen: undefined });
    this.onEnd?.(reason);
  }

  private update(next: Partial<DmP2pState>): void {
    if ((Object.keys(next) as (keyof DmP2pState)[]).every((k) => this.state[k] === next[k])) return;
    this.state = { ...this.state, ...next };
    for (const l of this.listeners) l();
  }
}

function withType(frame: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + frame.length);
  out[0] = STREAM_FRAME;
  out.set(frame, 1);
  return out;
}
