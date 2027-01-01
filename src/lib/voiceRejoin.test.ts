import { EventEmitter } from "node:events";

import { ConnectionError, DisconnectReason, ParticipantEvent, Track, type Room } from "livekit-client";
import { describe, expect, it, vi } from "vitest";

import { isRecoverableDisconnect, rejoinRoom, trackMicIntent, type RoomAccess } from "./voiceRejoin";

const ACCESS: RoomAccess = { url: "wss://sfu", token: "tok" };
const refusal = () => ConnectionError.notAllowed("invalid API key", 401);
const neverRenewed = async (): Promise<RoomAccess> => {
  throw new Error("renewed a token nobody refused");
};

function fakeRoom(connect: (url: string, token: string) => Promise<void>) {
  const lp = Object.assign(new EventEmitter(), {
    isMicrophoneEnabled: false,
    setMicrophoneEnabled: vi.fn(async (on: boolean) => {
      lp.isMicrophoneEnabled = on;
    }),
  });
  const room = Object.assign(new EventEmitter(), {
    localParticipant: lp,
    connect: vi.fn(connect),
  });
  return { room: room as unknown as Room, lp };
}

/** A clock the fake sleep advances, so backoff runs instantly. */
function clock() {
  let t = 0;
  return {
    now: () => t,
    sleep: vi.fn(async (ms: number) => {
      t += ms;
    }),
  };
}

describe("isRecoverableDisconnect", () => {
  it("rejoins dropped connections and stays down when told to", () => {
    expect(isRecoverableDisconnect(undefined)).toBe(true);
    expect(isRecoverableDisconnect(DisconnectReason.STATE_MISMATCH)).toBe(true);
    expect(isRecoverableDisconnect(DisconnectReason.SIGNAL_CLOSE)).toBe(true);
    expect(isRecoverableDisconnect(DisconnectReason.JOIN_FAILURE)).toBe(true);
    expect(isRecoverableDisconnect(DisconnectReason.UNKNOWN_REASON)).toBe(true);
    // The SDK's name for a server turning our token down, which a new token answers.
    expect(isRecoverableDisconnect(DisconnectReason.USER_REJECTED)).toBe(true);
    expect(isRecoverableDisconnect(DisconnectReason.CLIENT_INITIATED)).toBe(false);
    expect(isRecoverableDisconnect(DisconnectReason.DUPLICATE_IDENTITY)).toBe(false);
    expect(isRecoverableDisconnect(DisconnectReason.PARTICIPANT_REMOVED)).toBe(false);
    expect(isRecoverableDisconnect(DisconnectReason.ROOM_DELETED)).toBe(false);
  });
});

describe("rejoinRoom", () => {
  it("retries until the SFU takes us back, then republishes a live mic", async () => {
    let calls = 0;
    const { room, lp } = fakeRoom(async () => {
      if (++calls < 3) throw new Error("Failed to fetch");
    });
    const c = clock();
    const ok = await rejoinRoom(room, ACCESS, {
      renewAccess: neverRenewed,
      signal: new AbortController().signal,
      micWanted: () => true,
      ...c,
    });
    expect(ok).toBe(true);
    expect(room.connect).toHaveBeenCalledTimes(3);
    expect(room.connect).toHaveBeenCalledWith("wss://sfu", "tok");
    expect(lp.setMicrophoneEnabled).toHaveBeenCalledWith(true);
  });

  it("leaves a muted user muted", async () => {
    const { room, lp } = fakeRoom(async () => {});
    await rejoinRoom(room, ACCESS, {
      renewAccess: neverRenewed,
      signal: new AbortController().signal,
      micWanted: () => false,
      ...clock(),
    });
    expect(lp.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it("waits for the network instead of burning attempts while offline", async () => {
    const { room } = fakeRoom(async () => {});
    let online = false;
    const ok = await rejoinRoom(room, ACCESS, {
      renewAccess: neverRenewed,
      signal: new AbortController().signal,
      micWanted: () => false,
      ...clock(),
      isOnline: () => online,
      waitOnline: async () => {
        online = true;
      },
    });
    expect(ok).toBe(true);
    expect(room.connect).toHaveBeenCalledTimes(1);
  });

  it("gives up when the window runs out", async () => {
    const { room } = fakeRoom(async () => {
      throw new Error("Failed to fetch");
    });
    const ok = await rejoinRoom(room, ACCESS, {
      renewAccess: neverRenewed,
      signal: new AbortController().signal,
      micWanted: () => false,
      windowMs: 30_000,
      ...clock(),
    });
    expect(ok).toBe(false);
    expect(vi.mocked(room.connect).mock.calls.length).toBeGreaterThan(2);
  });

  it("stops when the call is left mid-rejoin", async () => {
    const ctrl = new AbortController();
    const { room } = fakeRoom(async () => {
      ctrl.abort();
      throw new Error("Failed to fetch");
    });
    const ok = await rejoinRoom(room, ACCESS, { signal: ctrl.signal, micWanted: () => true, renewAccess: neverRenewed, ...clock() });
    expect(ok).toBe(false);
    expect(room.connect).toHaveBeenCalledTimes(1);
  });
});

describe("rejoinRoom with a refused token", () => {
  /** A server that takes only `good`, as one restarted with a new key does. */
  const serverTaking = (good: string) =>
    fakeRoom(async (_url, token) => {
      if (token !== good) throw refusal();
    });
  const base = () => ({ signal: new AbortController().signal, micWanted: () => true });

  it("joins with a new one at once, the mic still live", async () => {
    const { room, lp } = serverTaking("new");
    const c = clock();
    const renewAccess = vi.fn(async () => ({ url: "wss://sfu", token: "new" }));
    expect(await rejoinRoom(room, ACCESS, { ...base(), renewAccess, ...c })).toBe(true);
    expect(vi.mocked(room.connect).mock.calls).toEqual([["wss://sfu", "tok"], ["wss://sfu", "new"]]);
    expect(renewAccess).toHaveBeenCalledTimes(1);
    expect(c.sleep).not.toHaveBeenCalled();
    expect(lp.setMicrophoneEnabled).toHaveBeenCalledWith(true);
  });

  it("doesn't try the old one again when the drop was the refusal", async () => {
    const { room } = serverTaking("new");
    const renewAccess = vi.fn(async () => ({ url: "wss://sfu", token: "new" }));
    expect(await rejoinRoom(room, ACCESS, { ...base(), renewAccess, refused: true, ...clock() })).toBe(true);
    expect(vi.mocked(room.connect).mock.calls).toEqual([["wss://sfu", "new"]]);
  });

  it("keeps asking while the broker is down", async () => {
    const { room } = serverTaking("new");
    let asked = 0;
    const renewAccess = async () => {
      if (++asked < 6) throw new Error("Failed to fetch");
      return { url: "wss://sfu", token: "new" };
    };
    expect(await rejoinRoom(room, ACCESS, { ...base(), renewAccess, ...clock() })).toBe(true);
    // The refused token isn't offered again in between.
    expect(vi.mocked(room.connect).mock.calls.map(([, token]) => token)).toEqual(["tok", "new"]);
  });

  it("renews again when the server restarts twice", async () => {
    const { room } = serverTaking("second");
    const minted = ["first", "second"];
    const renewAccess = async () => ({ url: "wss://sfu", token: minted.shift()! });
    expect(await rejoinRoom(room, ACCESS, { ...base(), renewAccess, ...clock() })).toBe(true);
    expect(vi.mocked(room.connect).mock.calls.map(([, token]) => token)).toEqual(["tok", "first", "second"]);
  });

  it("gives up on a server that refuses new tokens too", async () => {
    const { room } = serverTaking("none of them");
    let n = 0;
    const renewAccess = vi.fn(async () => ({ url: "wss://sfu", token: `new-${++n}` }));
    const c = clock();
    expect(await rejoinRoom(room, ACCESS, { ...base(), renewAccess, ...c })).toBe(false);
    expect(renewAccess).toHaveBeenCalledTimes(3);
    expect(c.now()).toBeLessThan(30_000);
  });

  it("keeps the token through failures that aren't a refusal", async () => {
    const failures = [
      ConnectionError.serverUnreachable("server was not reachable"),
      ConnectionError.timeout("join timed out"),
      ConnectionError.internal("bad gateway", { status: 502 }),
    ];
    const { room } = fakeRoom(async () => {
      const err = failures.shift();
      if (err) throw err;
    });
    expect(await rejoinRoom(room, ACCESS, { ...base(), renewAccess: neverRenewed, ...clock() })).toBe(true);
    expect(new Set(vi.mocked(room.connect).mock.calls.map(([, token]) => token))).toEqual(new Set(["tok"]));
  });

  it("doesn't join when the call is left while a token is minted", async () => {
    const ctrl = new AbortController();
    const { room } = serverTaking("new");
    const renewAccess = async () => {
      ctrl.abort();
      return { url: "wss://sfu", token: "new" };
    };
    expect(await rejoinRoom(room, ACCESS, { ...base(), signal: ctrl.signal, renewAccess, ...clock() })).toBe(false);
    expect(room.connect).toHaveBeenCalledTimes(1);
  });
});

describe("trackMicIntent", () => {
  it("ignores the unpublish a dropping connection performs", () => {
    const { room, lp } = fakeRoom(async () => {});
    const intent = trackMicIntent(room);
    lp.emit(ParticipantEvent.LocalTrackPublished, { source: Track.Source.Microphone, isMuted: false });
    expect(intent.wanted()).toBe(true);

    // LiveKit unpublishes while still reporting Connected.
    lp.emit(ParticipantEvent.LocalTrackUnpublished, { source: Track.Source.Microphone });
    expect(intent.wanted()).toBe(true);

    lp.emit(ParticipantEvent.TrackMuted, { source: Track.Source.Microphone });
    expect(intent.wanted()).toBe(false);
    lp.emit(ParticipantEvent.TrackUnmuted, { source: Track.Source.Microphone, isMuted: false });
    expect(intent.wanted()).toBe(true);
    lp.emit(ParticipantEvent.TrackMuted, { source: Track.Source.Camera });
    expect(intent.wanted()).toBe(true);
    intent.dispose();
  });
});
