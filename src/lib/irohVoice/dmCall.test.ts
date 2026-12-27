import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { packControlStream, packFrameStream, parseStream } from "@/concord/lib/irohVideo";
import { DM_P2P_CONNECT_MS, DmP2pCall, type DmP2pEngines } from "@/lib/irohVoice/dmCall";
import { encodeNodeAddr } from "@/lib/webxdcRealtime";

type Events = Parameters<DmP2pEngines["bind"]>[0];

function setup() {
  const h = { events: undefined as unknown as Events, links: undefined as unknown as Parameters<DmP2pEngines["video"]>[0] };
  const node = {
    nodeAddrJson: () => '{"id":"me"}',
    expect: vi.fn(),
    dial: vi.fn(async () => undefined as void),
    send: vi.fn(() => true),
    sendStream: vi.fn(async () => true),
    sendControl: vi.fn(async (_json: string) => true),
    close: vi.fn(async () => undefined),
  };
  const audio = { addPeer: vi.fn(), receive: vi.fn(), setTrack: vi.fn(async () => undefined), setMuted: vi.fn(), setSpeaker: vi.fn(async () => undefined), setPeerGain: vi.fn(), levelOf: () => 0, micLevel: () => 0, close: vi.fn(async () => undefined) };
  const video = { onStream: vi.fn(), setSource: vi.fn(async () => undefined), setWatched: vi.fn(), remoteTrack: () => undefined, subscribe: () => () => true, close: vi.fn() };
  const call = new DmP2pCall({
    bind: async (events) => ((h.events = events), node),
    audio: () => audio,
    video: (links) => ((h.links = links), video),
    decodes: async () => ["h264", "vp8"],
  } as DmP2pEngines);
  const ended = vi.fn();
  call.onEnd = ended;
  const controls = () => node.sendControl.mock.calls.map(([json]) => JSON.parse(json) as Record<string, unknown>);
  return { h, node, audio, video, call, ended, controls };
}

describe("a DM call on Vector's protocol", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("offers its address, dials the answer's and says it is muted once up", async () => {
    const { h, node, call, controls } = setup();
    expect(await call.open()).toEqual({ nodeAddr: encodeNodeAddr('{"id":"me"}'), decodes: ["h264", "vp8"] });
    call.setMuted(true);
    await call.dial(encodeNodeAddr('{"id":"them"}'), "abc", ["vp8"]);
    expect(node.dial).toHaveBeenCalledWith('{"id":"them"}', "abc");
    expect(controls()).toEqual([]);
    h.events.onOpen();
    expect(call.getState().phase).toBe("active");
    expect(controls()).toEqual([{ t: "mute", on: true }]);
  });

  it("moves video frames without the voice Channel's type byte, and its controls to the control stream", async () => {
    const { h, node, video, call, controls } = setup();
    await call.open();
    call.expect("abc", ["vp8"]);
    h.events.onOpen();
    // Only what they decode, and to them unasked.
    expect(video.onStream.mock.calls.map(([, b]) => parseStream(b))).toEqual([
      { control: { t: "unsupported", codec: "h264" } },
      { control: { t: "watch", camera: true, screen: true } },
    ]);
    const frame = packFrameStream({ seq: 1, tsUs: 2, key: true, kind: "camera", codec: "vp8" }, new Uint8Array([9]));
    await h.links.sendStream("peer", frame, 1, 5);
    expect(node.sendStream).toHaveBeenCalledWith(frame.slice(1), 1, 5);
    h.events.onStream(frame.slice(1));
    expect(video.onStream.mock.lastCall![1]).toEqual(frame);
    await h.links.sendStream("peer", packControlStream({ t: "key", kind: "screen" }), 1, 5);
    expect(controls()).toEqual([{ t: "keyframe_request", kind: "screen" }]);
  });

  it("reads the peer's controls, skipping one it doesn't know", async () => {
    const { h, video, call, ended } = setup();
    await call.open();
    call.expect("abc", ["vp8"]);
    h.events.onOpen();
    h.events.onControl('{"t":"hologram","on":true}');
    h.events.onControl("nonsense");
    h.events.onControl('{"t":"mute","on":true}');
    h.events.onControl('{"t":"video","camera":true,"screen":false,"audio":false}');
    expect(call.getState()).toMatchObject({ peerMuted: true, peerSending: { camera: true, screen: false } });
    expect(video.setWatched).toHaveBeenCalledWith("peer", { camera: true, screen: false });
    h.events.onControl('{"t":"bye"}');
    expect(ended).toHaveBeenCalledExactlyOnceWith("hangup");
  });

  it("sends no video message to a peer that declared no decoders", async () => {
    const { h, call, controls } = setup();
    await call.open();
    call.expect("abc", []);
    h.events.onOpen();
    call.setSources({ camera: {} as MediaStreamTrack });
    await h.links.sendStream("peer", packControlStream({ t: "key", kind: "camera" }), 1, 5);
    expect(controls()).toEqual([]);
  });

  it("fails when nobody dials in time, but not once connected", async () => {
    const waiting = setup();
    await waiting.call.open();
    waiting.call.expect("abc", []);
    vi.advanceTimersByTime(DM_P2P_CONNECT_MS);
    expect(waiting.ended).toHaveBeenCalledExactlyOnceWith("failed");
    expect(waiting.node.close).toHaveBeenCalled();

    const up = setup();
    await up.call.open();
    up.call.expect("abc", []);
    up.h.events.onOpen();
    vi.advanceTimersByTime(DM_P2P_CONNECT_MS);
    expect(up.ended).not.toHaveBeenCalled();
    up.call.close();
  });

  it("closes an endpoint that binds after the call was left, and reports nothing", async () => {
    const { node, call, ended } = setup();
    const opening = call.open();
    call.close();
    expect(await opening).toBeNull();
    expect(node.close).toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
  });
});
