import { createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { Track } from "livekit-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CallStage } from "./CallStage";
import { CALL_STAGE_SLOT_ATTR, CHAT_RESERVE } from "./callStageLayout";
import { ScreenShareWatchContext } from "@/contexts/ScreenShareWatchContext";
import { playScreenShareEndSound, playScreenShareSound } from "@/lib/callSounds";

const runtime = vi.hoisted(() => ({
  participants: [] as Array<Record<string, unknown>>,
  tracks: [] as Array<Record<string, unknown>>,
  streaming: new Set<string>(),
  volumes: {} as Record<string, number>,
  connectionState: "connected",
  call: {
    stageFloating: false,
    floatingVariant: null as "desktop" | "mobile" | null,
    stageDocked: true,
    exiting: false,
    activeCall: null as Record<string, unknown> | null,
  },
}));

const setStageOpen = vi.hoisted(() => vi.fn());

vi.mock("@livekit/components-react", () => ({
  useConnectionState: () => runtime.connectionState,
  useParticipants: () => runtime.participants,
  useSpeakingParticipants: () => [],
  useTracks: () => runtime.tracks,
  useRoomContext: () => ({ localParticipant: { joinedAt: new Date(0) } }),
  VideoTrack: () => <div data-testid="video-track" />,
}));

vi.mock("@/components/chat/CallControls", () => ({
  MicButton: () => <button type="button" aria-label="Mute microphone" />,
  CameraButton: () => <button type="button" aria-label="Turn on camera" />,
  ScreenShareButton: () => <button type="button" aria-label="Share screen" />,
  RaiseHandButton: () => null,
  ReactionsMenu: () => null,
  LeaveButton: () => <button type="button" aria-label="Leave call" />,
}));
vi.mock("@/components/chat/VoiceBar", () => ({
  DeviceMenu: () => <button type="button" aria-label="Audio settings" />,
}));
vi.mock("@/components/VoiceUserContextMenu", () => ({
  VoiceUserContextMenu: ({ children }: { children: React.ReactNode }) => children,
  VolumeSliderRow: () => null,
  PlaybackVolumeValue: () => null,
}));
vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name }: { name?: string }) => <>{name}</>,
}));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: { metadata: {} } }) }));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey: string) => (pubkey === "a".repeat(64) ? "Me" : "Friend"),
}));
vi.mock("@/contexts/VoiceIdentityContext", () => ({
  useVoiceIdentity: () => (identity: string) => ({
    pubkey: identity === "local" ? "a".repeat(64) : identity === "remote" ? "b".repeat(64) : identity.padEnd(64, "c"),
    verified: true,
  }),
}));
vi.mock("@/contexts/CallSignalsContext", () => ({
  useCallSignals: () => ({ enabled: false, reactions: [], hevcScreenShare: undefined }),
}));
vi.mock("@/hooks/useCall", () => ({
  useCall: () => ({ ...runtime.call, setStageOpen }),
}));
vi.mock("@/hooks/useVoiceActivity", () => ({
  useVoiceActivity: () => ({ raisedHands: new Set(), streamingPubkeys: runtime.streaming }),
}));
vi.mock("@/hooks/useUserVolume", () => ({
  useUserVolume: (pubkey: string) => [runtime.volumes[pubkey] ?? 1, vi.fn()],
  useScreenShareVolume: () => [1, vi.fn()],
}));
vi.mock("@/lib/callSounds", () => ({ playScreenShareSound: vi.fn(), playScreenShareEndSound: vi.fn() }));
vi.mock("@/lib/hevcScreenShare", () => ({ isHevcScreenShareParticipant: () => false }));

function participant(identity: string, isLocal: boolean) {
  return {
    identity,
    isLocal,
    isMicrophoneEnabled: true,
    joinedAt: new Date(0),
    setVolume: vi.fn(),
    getTrackPublication: () => undefined,
  };
}

const local = participant("local", true);
const remote = participant("remote", false);

function camera(of: Record<string, unknown>) {
  return {
    participant: of,
    source: Track.Source.Camera,
    publication: { track: {}, isMuted: false, trackSid: `${of.identity}-cam` },
  };
}

// The setup's matchMedia matches nothing: a phone, as far as useIsDesktop knows.
const phoneMedia = vi.mocked(window.matchMedia).getMockImplementation()!;

afterEach(() => {
  vi.mocked(window.matchMedia).mockImplementation(phoneMedia);
  runtime.participants = [];
  runtime.tracks = [];
  runtime.streaming = new Set();
  runtime.volumes = {};
  runtime.connectionState = "connected";
  runtime.call.stageDocked = true;
  runtime.call.exiting = false;
  runtime.call.activeCall = null;
  vi.clearAllMocks();
});

describe("docked call layout", () => {
  it("plays a remote mic boosted past 200% at its full gain", () => {
    vi.mocked(window.matchMedia).mockImplementation(
      (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList,
    );
    runtime.volumes = { ["b".repeat(64)]: 3.5 };
    runtime.participants = [local, remote];
    runtime.tracks = [camera(remote)];
    render(<CallStage open callLabel="Friend" />);
    expect(remote.setVolume).toHaveBeenCalledWith(3.5, Track.Source.Microphone);
    expect(local.setVolume).not.toHaveBeenCalled();
  });

  it("shows a voice-only channel call as the hero with its controls, not a stage", () => {
    runtime.participants = [local, remote];
    render(<CallStage open callLabel="#general" />);
    const hero = screen.getByRole("region", { name: "Call" });
    expect(within(hero).getByText("You")).toBeInTheDocument();
    expect(within(hero).getByText("Friend")).toBeInTheDocument();
    expect(within(hero).getByRole("button", { name: "Leave call" })).toBeInTheDocument();
    expect(within(hero).getByRole("button", { name: "Audio settings" })).toBeInTheDocument();
    expect(screen.queryByRole("separator", { name: "Resize call pane" })).not.toBeInTheDocument();
  });

  it("folds a crowded room's extra people into a count", () => {
    runtime.participants = [local, ...Array.from({ length: 9 }, (_, i) => participant(`remote-${i}`, false))];
    render(<CallStage open callLabel="#general" />);
    const hero = screen.getByRole("region", { name: "Call" });
    expect(within(hero).getAllByText("Friend")).toHaveLength(7);
    expect(within(hero).getByText("+2")).toBeInTheDocument();
    expect(within(hero).getByText("You")).toBeInTheDocument();
  });

  it("reads Calling… in a DM until the peer is in the room, then runs the clock", () => {
    runtime.call.activeCall = { dm: { peer: "b".repeat(64) } };
    runtime.participants = [local];
    const { rerender } = render(<CallStage open callLabel="Friend" />);
    expect(screen.getByText("Calling…")).toBeInTheDocument();

    runtime.participants = [local, remote];
    rerender(<CallStage open callLabel="Friend" />);
    expect(screen.queryByText("Calling…")).not.toBeInTheDocument();
    expect(screen.getByText("0:00")).toBeInTheDocument();
  });

  it("shows a voice-only DM as both people side by side", () => {
    runtime.call.activeCall = { dm: { peer: "b".repeat(64) } };
    runtime.participants = [local, remote];
    render(<CallStage open callLabel="Friend call" />);
    const hero = screen.getByRole("region", { name: "Call" });
    expect(within(hero).getByText("You")).toBeInTheDocument();
    expect(within(hero).getByText("Friend")).toBeInTheDocument();
    expect(within(hero).getByRole("button", { name: "Leave call" })).toBeInTheDocument();
    expect(within(hero).queryByTitle("Me (you)")).not.toBeInTheDocument();
  });

  it("names the ringing peer in the DM hero before they join", () => {
    runtime.call.activeCall = { dm: { peer: "b".repeat(64) } };
    runtime.participants = [local];
    render(<CallStage open callLabel="Friend call" />);
    const hero = screen.getByRole("region", { name: "Call" });
    expect(within(hero).getByText("Friend")).toBeInTheDocument();
    expect(within(hero).getByText("Calling…")).toBeInTheDocument();
  });

  it("expands the DM hero to full screen and back", () => {
    runtime.call.activeCall = { dm: { peer: "b".repeat(64) } };
    runtime.participants = [local, remote];
    render(<CallStage open callLabel="Friend call" />);
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    const dialog = screen.getByRole("dialog", { name: "Call" });
    expect(within(dialog).getByText("You")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Exit full screen" }));
    expect(screen.queryByRole("dialog", { name: "Call" })).not.toBeInTheDocument();
  });

  it("promotes to the stage when video starts and collapses back on Hide video", () => {
    vi.mocked(window.matchMedia).mockImplementation(
      (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList,
    );
    runtime.participants = [local, remote];
    runtime.tracks = [camera(remote)];
    render(<CallStage open callLabel="Friend" />);
    expect(screen.getByRole("separator", { name: "Resize call pane" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Leave call" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide video" }));
    expect(setStageOpen).toHaveBeenCalledWith(false);
  });

  it("draws the docked stage no taller than its chat column leaves room for", () => {
    vi.mocked(window.matchMedia).mockImplementation(
      (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList,
    );
    localStorage.setItem("armada:call-stage:docked-height", "700");
    const column = document.createElement("div");
    Object.defineProperty(column, "clientHeight", { value: 800 });
    const slot = document.createElement("div");
    slot.setAttribute(CALL_STAGE_SLOT_ATTR, "");
    column.appendChild(slot);
    document.body.appendChild(column);
    try {
      runtime.participants = [local, remote];
      runtime.tracks = [camera(remote)];
      render(<CallStage open callLabel="Friend" />, { container: slot });
      const box = screen.getByRole("separator", { name: "Resize call pane" }).parentElement!;
      expect(box.style.height).toBe(`${800 - CHAT_RESERVE}px`);
    } finally {
      column.remove();
      localStorage.removeItem("armada:call-stage:docked-height");
    }
  });

  it("keeps a collapsed stage as the hero, offering to show the video", () => {
    runtime.participants = [local, remote];
    runtime.tracks = [camera(remote)];
    render(<CallStage open={false} callLabel="Friend" />);
    expect(screen.queryByRole("separator", { name: "Resize call pane" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show video" }));
    expect(setStageOpen).toHaveBeenCalledWith(true);
  });

  it("gives a 1:1 call's stage to the peer and hides our own camera-off tile", () => {
    runtime.participants = [local, remote];
    runtime.tracks = [camera(remote)];
    render(<CallStage open callLabel="Friend" />);
    expect(screen.getAllByTestId("video-track")).toHaveLength(1);
    expect(screen.queryByText(/\(you\)/)).not.toBeInTheDocument();
  });

  it("keeps a late-joining streamer on screen in a crowded room", () => {
    runtime.participants = [local, ...Array.from({ length: 9 }, (_, i) => participant(`remote-${i}`, false))];
    runtime.streaming = new Set(["remote-8".padEnd(64, "c")]);
    render(<CallStage open callLabel="#general" />);
    const hero = screen.getByRole("region", { name: "Call" });
    expect(within(hero).getAllByRole("button", { name: "Watch stream" })).toHaveLength(1);
    expect(within(hero).getByText("+2")).toBeInTheDocument();
  });

  it("tunes into a streamer from the LIVE badge on their avatar", () => {
    runtime.participants = [local, remote];
    runtime.streaming = new Set(["b".repeat(64)]);
    const watch = vi.fn();
    render(
      <ScreenShareWatchContext.Provider value={{ watching: new Set(), watch, stopWatching: vi.fn() }}>
        <CallStage open callLabel="#general" />
      </ScreenShareWatchContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Watch stream" }));
    expect(watch).toHaveBeenCalledWith("b".repeat(64));
  });

  it("offers an unwatched screen share as a Watch stream tile, not its video", () => {
    const sharer = {
      ...participant("sharer", false),
      getTrackPublication: (source: Track.Source) => (source === Track.Source.ScreenShare ? {} : undefined),
    };
    runtime.participants = [local, remote, sharer];
    runtime.tracks = [
      camera(remote),
      { participant: sharer, source: Track.Source.ScreenShare, publication: { track: {}, isMuted: false, trackSid: "ss" } },
    ];
    render(<CallStage open callLabel="#general" />);
    expect(screen.getAllByTestId("video-track")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Watch stream/ })[0]).toBeInTheDocument();
  });

  it("lets a sharer's stream stand in for their avatar card", () => {
    const sharer = {
      ...participant("sharer", false),
      getTrackPublication: (source: Track.Source) => (source === Track.Source.ScreenShare ? {} : undefined),
    };
    runtime.participants = [local, remote, sharer];
    runtime.tracks = [
      camera(remote),
      { participant: sharer, source: Track.Source.ScreenShare, publication: { track: {}, isMuted: false, trackSid: "ss" } },
    ];
    render(<CallStage open callLabel="#general" />);
    // The camera's nameplate and the stream tile's name: no third "Friend" card for the sharer.
    expect(screen.getAllByText("Friend")).toHaveLength(2);
  });

  describe("a sharer's camera", () => {
    const sharerWith = (cameraMuted: boolean) => {
      const sharer = {
        ...participant("sharer", false),
        getTrackPublication: (source: Track.Source) => (source === Track.Source.ScreenShare ? {} : undefined),
      };
      const cam = camera(sharer);
      cam.publication.isMuted = cameraMuted;
      runtime.participants = [local, remote, sharer];
      runtime.tracks = [
        camera(remote),
        cam,
        { participant: sharer, source: Track.Source.ScreenShare, publication: { track: {}, isMuted: false, trackSid: "ss" } },
      ];
    };

    it("gives its card to the share when the camera is off", () => {
      sharerWith(true);
      render(<CallStage open callLabel="#general" />);
      expect(screen.getAllByText("Friend")).toHaveLength(2);
    });

    it("keeps its own card beside the share when the camera is on", () => {
      sharerWith(false);
      render(<CallStage open callLabel="#general" />);
      expect(screen.getAllByText("Friend")).toHaveLength(3);
    });
  });

  describe("hiding participants without video", () => {
    const desktop = () =>
      vi.mocked(window.matchMedia).mockImplementation(
        (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList,
      );
    const third = participant("third", false);

    afterEach(() => localStorage.removeItem("armada:call-stage:hide-non-video"));

    it("drops cards without video on request and offers to bring them back", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [camera(remote)];
      render(<CallStage open callLabel="#general" />);
      expect(screen.getByText(/\(you\)/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Hide participants without video" }));
      expect(screen.queryByText(/\(you\)/)).not.toBeInTheDocument();
      expect(screen.getAllByTestId("video-track")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Show all participants" }));
      expect(screen.getByText(/\(you\)/)).toBeInTheDocument();
    });

    const ownScreen = () => ({
      participant: local,
      source: Track.Source.ScreenShare,
      publication: { track: {}, isMuted: false, trackSid: "own-ss" },
    });

    it("offers no toggle while our own screen share is the only video", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [ownScreen()];
      render(<CallStage open callLabel="#general" />);
      expect(screen.getAllByText("Friend")).toHaveLength(2);
      expect(screen.queryByRole("button", { name: /without video/ })).not.toBeInTheDocument();
    });

    it("keeps our own screen share when hiding beside someone else's video", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [ownScreen(), camera(remote)];
      render(<CallStage open callLabel="#general" />);
      fireEvent.click(screen.getByRole("button", { name: "Hide participants without video" }));
      expect(screen.getAllByTestId("video-track")).toHaveLength(2);
      expect(screen.getAllByText("Friend")).toHaveLength(1);
    });

    it("treats a camera that was turned off as a card without video", () => {
      desktop();
      runtime.participants = [local, remote, third];
      const cameraOff = camera(remote);
      cameraOff.publication.isMuted = true;
      runtime.tracks = [camera(third), cameraOff];
      render(<CallStage open callLabel="#general" />);
      expect(screen.getAllByText("Friend")).toHaveLength(2);
      fireEvent.click(screen.getByRole("button", { name: "Hide participants without video" }));
      expect(screen.getAllByText("Friend")).toHaveLength(1);
    });

    it("hides our own screen share from us on request, and brings it back", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [ownScreen(), camera(remote)];
      render(<CallStage open callLabel="#general" />);
      expect(screen.getAllByTestId("video-track")).toHaveLength(2);
      fireEvent.click(screen.getByRole("button", { name: "Hide my screen share" }));
      expect(screen.getAllByTestId("video-track")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Show my screen share" }));
      expect(screen.getAllByTestId("video-track")).toHaveLength(2);
    });

    it("gives our card back while our own share is hidden from us", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [ownScreen(), camera(remote)];
      render(<CallStage open callLabel="#general" />);
      expect(screen.getByText(/\(you\)/)).toHaveTextContent("Me's screen (you)");
      fireEvent.click(screen.getByRole("button", { name: "Hide my screen share" }));
      expect(screen.getByText(/\(you\)/)).toHaveTextContent("Me (you)");
    });

    it("keeps us on our own stage when we share alone and hide it", () => {
      desktop();
      runtime.participants = [local];
      runtime.tracks = [ownScreen()];
      render(<CallStage open callLabel="#general" />);
      fireEvent.click(screen.getByRole("button", { name: "Hide my screen share" }));
      expect(screen.queryAllByTestId("video-track")).toHaveLength(0);
      expect(screen.getByText(/\(you\)/)).toBeInTheDocument();
    });

    it("shows our own share again in the next call", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [ownScreen()];
      const first = render(<CallStage open callLabel="#general" />);
      fireEvent.click(screen.getByRole("button", { name: "Hide my screen share" }));
      expect(screen.queryAllByTestId("video-track")).toHaveLength(0);
      first.unmount();
      render(<CallStage open callLabel="#general" />);
      expect(screen.getAllByTestId("video-track")).toHaveLength(1);
    });

    it("offers no own-share option when we are not sharing", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [camera(remote)];
      render(<CallStage open callLabel="#general" />);
      expect(screen.queryByRole("button", { name: /my screen share/ })).not.toBeInTheDocument();
    });

    it("remembers the choice on this device", () => {
      desktop();
      localStorage.setItem("armada:call-stage:hide-non-video", "true");
      runtime.participants = [local, remote, third];
      runtime.tracks = [camera(remote)];
      render(<CallStage open callLabel="#general" />);
      expect(screen.queryByText(/\(you\)/)).not.toBeInTheDocument();
    });

    it("offers no toggle while only our own camera is on", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [camera(local)];
      render(<CallStage open callLabel="#general" />);
      expect(screen.queryByRole("button", { name: /without video/ })).not.toBeInTheDocument();
    });

    it("offers no toggle in a 1:1 call, which already leaves out our own camera-off tile", () => {
      desktop();
      runtime.participants = [local, remote];
      runtime.tracks = [camera(remote)];
      render(<CallStage open callLabel="Friend" />);
      expect(screen.queryByRole("button", { name: /without video/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "People in this call" })).not.toBeInTheDocument();
    });

    it("lists everyone in the call from the count chip, hidden or not", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [camera(remote)];
      render(<CallStage open callLabel="#general" />);
      fireEvent.click(screen.getByRole("button", { name: "Hide participants without video" }));
      fireEvent.click(screen.getByRole("button", { name: "People in this call" }));
      const list = within(screen.getByRole("dialog")).getByRole("list");
      expect(within(list).getAllByRole("listitem")).toHaveLength(3);
      expect(within(list).getByText(/\(you\)/)).toBeInTheDocument();
    });

    const mouseOver = (el: Element) => {
      // jsdom drops pointerType from the init dict; React derives enter from pointerover.
      const over = createEvent.pointerOver(el);
      Object.defineProperty(over, "pointerType", { value: "mouse" });
      fireEvent(el, over);
    };

    it("pins the roster open on a click after a hover opened it, and closes on the next", () => {
      desktop();
      runtime.participants = [local, remote, third];
      runtime.tracks = [camera(remote)];
      render(<CallStage open callLabel="#general" />);
      const chip = screen.getByRole("button", { name: "People in this call" });
      mouseOver(chip);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      fireEvent.click(chip);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      fireEvent.click(chip);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("insets our camera in a 1:1 video call", () => {
    runtime.participants = [local, remote];
    runtime.tracks = [camera(remote), camera(local)];
    render(<CallStage open callLabel="Friend" />);
    const self = screen.getByText(/\(you\)/).closest(".aspect-video");
    expect(self).toHaveClass("absolute");
  });

  it("opens theater on a phone when video starts in the docked call", () => {
    runtime.participants = [local, remote];
    const { rerender } = render(<CallStage open callLabel="Friend" />);
    expect(screen.queryByRole("dialog", { name: "Call" })).not.toBeInTheDocument();

    runtime.tracks = [camera(remote)];
    rerender(<CallStage open callLabel="Friend" />);
    expect(screen.getByRole("dialog", { name: "Call" })).toBeInTheDocument();
  });

  it("leaves theater alone when the stage is not docked", () => {
    runtime.call.stageDocked = false;
    runtime.participants = [local, remote];
    const { rerender } = render(<CallStage open callLabel="Friend" />);
    runtime.tracks = [camera(remote)];
    rerender(<CallStage open callLabel="Friend" />);
    expect(screen.queryByRole("dialog", { name: "Call" })).not.toBeInTheDocument();
  });
});

describe("screen share chirps", () => {
  const sharer = {
    ...participant("sharer", false),
    getTrackPublication: (source: Track.Source) => (source === Track.Source.ScreenShare ? {} : undefined),
  };

  it("chirps up when a share starts and down when it ends", () => {
    runtime.participants = [local, remote];
    const { rerender } = render(<CallStage open callLabel="#general" />);
    runtime.participants = [local, remote, sharer];
    rerender(<CallStage open callLabel="#general" />);
    expect(playScreenShareSound).toHaveBeenCalledTimes(1);
    expect(playScreenShareEndSound).not.toHaveBeenCalled();

    runtime.participants = [local, remote];
    rerender(<CallStage open callLabel="#general" />);
    expect(playScreenShareEndSound).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when our own reconnect drops every share", () => {
    runtime.participants = [local, remote, sharer];
    const { rerender } = render(<CallStage open callLabel="#general" />);
    runtime.connectionState = "reconnecting";
    runtime.participants = [local];
    rerender(<CallStage open callLabel="#general" />);
    expect(playScreenShareEndSound).not.toHaveBeenCalled();
  });
});
