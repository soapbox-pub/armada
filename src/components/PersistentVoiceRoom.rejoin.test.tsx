import { EventEmitter } from "node:events";

import { RoomContext } from "@livekit/components-react";
import { act, render, waitFor } from "@testing-library/react";
import { ConnectionError, DisconnectReason, ParticipantEvent, RoomEvent, Track, type Room } from "livekit-client";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { AutoRejoin } from "./PersistentVoiceRoom";

// jsdom has no AudioWorkletNode for the noise-suppression worklet; nothing here uses it.
vi.mock("@/lib/voiceProcessor", () => ({ syncMicProcessing: vi.fn(), setMicGain: vi.fn() }));

/** A room whose server takes only `tokens.good`, reporting a refusal as the SDK does. */
function fakeRoom(tokens: { good: string }) {
  const lp = Object.assign(new EventEmitter(), {
    isMicrophoneEnabled: false,
    setMicrophoneEnabled: vi.fn(async () => {}),
  });
  const room = Object.assign(new EventEmitter(), {
    localParticipant: lp,
    connect: vi.fn(async (_url: string, token: string) => {
      if (token === tokens.good) return;
      room.emit(RoomEvent.Disconnected, DisconnectReason.USER_REJECTED);
      throw ConnectionError.notAllowed("invalid API key", 401);
    }),
  });
  return { room, lp };
}

/** The call's token as state, as the rooms hold it: renewing it changes AutoRejoin's props. */
function Call({ room, minted, onGiveUp, onRejoining }: { room: unknown; minted: string[]; onGiveUp: () => void; onRejoining: (on: boolean) => void }) {
  const [token, setToken] = useState("old");
  return (
    <RoomContext.Provider value={room as Room}>
      <AutoRejoin
        serverUrl="wss://sfu"
        token={token}
        renewAccess={async () => {
          const next = minted.shift()!;
          setToken(next);
          // The new props are on screen before the rejoin goes on.
          await new Promise((r) => setTimeout(r, 20));
          return { url: "wss://sfu", token: next };
        }}
        onRejoiningChange={onRejoining}
        onGiveUp={onGiveUp}
      />
    </RoomContext.Provider>
  );
}

const tokensTried = (room: { connect: { mock: { calls: unknown[][] } } }) => room.connect.mock.calls.map(([, token]) => token);

describe("AutoRejoin", () => {
  it("comes back with a new token and a live mic once the server refuses the old one", async () => {
    const { room, lp } = fakeRoom({ good: "new" });
    const onGiveUp = vi.fn();
    const onRejoining = vi.fn();
    render(<Call room={room} minted={["new"]} onGiveUp={onGiveUp} onRejoining={onRejoining} />);
    lp.emit(ParticipantEvent.LocalTrackPublished, { source: Track.Source.Microphone, isMuted: false });

    await act(async () => void room.emit(RoomEvent.Disconnected, undefined));
    await waitFor(() => expect(onRejoining).toHaveBeenLastCalledWith(false));
    expect(tokensTried(room)).toEqual(["old", "new"]);
    expect(lp.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it("recovers a join refused from the start, without offering that token again", async () => {
    const { room } = fakeRoom({ good: "new" });
    const onGiveUp = vi.fn();
    const onRejoining = vi.fn();
    render(<Call room={room} minted={["new"]} onGiveUp={onGiveUp} onRejoining={onRejoining} />);

    await act(async () => void room.emit(RoomEvent.Disconnected, DisconnectReason.USER_REJECTED));
    await waitFor(() => expect(onRejoining).toHaveBeenLastCalledWith(false));
    expect(tokensTried(room)).toEqual(["new"]);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it("rejoins a later drop with the token it holds by then", async () => {
    const tokens = { good: "new" };
    const { room } = fakeRoom(tokens);
    const onRejoining = vi.fn();
    render(<Call room={room} minted={["new"]} onGiveUp={vi.fn()} onRejoining={onRejoining} />);
    await act(async () => void room.emit(RoomEvent.Disconnected, undefined));
    await waitFor(() => expect(onRejoining).toHaveBeenLastCalledWith(false));

    room.connect.mockClear();
    await act(async () => void room.emit(RoomEvent.Disconnected, undefined));
    await waitFor(() => expect(onRejoining).toHaveBeenCalledTimes(4));
    expect(tokensTried(room)).toEqual(["new"]);
  });

  it("leaves a removal alone", async () => {
    const { room } = fakeRoom({ good: "old" });
    const onRejoining = vi.fn();
    render(<Call room={room} minted={[]} onGiveUp={vi.fn()} onRejoining={onRejoining} />);
    await act(async () => void room.emit(RoomEvent.Disconnected, DisconnectReason.PARTICIPANT_REMOVED));
    expect(room.connect).not.toHaveBeenCalled();
    expect(onRejoining).not.toHaveBeenCalled();
  });
});
