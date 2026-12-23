import { useTracks } from "@livekit/components-react";
import type { TrackReference } from "@livekit/components-react";
import { RemoteVideoTrack, Track } from "livekit-client";
import { EyeOff, Fullscreen, PictureInPicture2, Shrink } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { streamOwnerKey, useScreenShareWatch } from "@/contexts/ScreenShareWatchContext";
import {
  p2pStreamKey,
  StreamPopoutContext,
  supportsStreamPopout,
  useStreamPopouts,
  type StreamPopoutWindow,
} from "@/contexts/StreamPopoutContext";
import { useVoiceIdentity } from "@/contexts/VoiceIdentityContext";
import { callGateVersion, callShows, subscribeCallGate } from "@/concord/lib/callGate";
import { useAuthor } from "@/hooks/useAuthor";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t, useIntl } from "@/i18n";
import { useIrohPeers } from "@/lib/irohVoice/peers";
import { cn } from "@/lib/utils";

/** A real file, not about:blank: the desktop shell only opens windows on the app's own origin. */
const POPOUT_URL = "/stream-popout.html";
const POPOUT_ROOT_ID = "stream-popout";
const POLL_MS = 250;

type ElementInfo = Parameters<RemoteVideoTrack["observeElementInfo"]>[0];

/** The popout's drawing root, once its page (not the blank one before it) is there. */
function popoutRoot(win: Window): HTMLElement | null {
  try {
    return win.document.getElementById(POPOUT_ROOT_ID);
  } catch {
    return null;
  }
}

/**
 * Holds the windows streams are popped out into. Sits above the call stage, so a
 * window outlives its tile: collapsing the stage or changing channel leaves it up.
 */
export function StreamPopoutProvider({ children }: { children: React.ReactNode }) {
  const [windows, setWindows] = useState<ReadonlyMap<string, StreamPopoutWindow>>(() => new Map());
  const windowsRef = useRef(windows);

  const update = useCallback((next: ReadonlyMap<string, StreamPopoutWindow>) => {
    windowsRef.current = next;
    setWindows(next);
  }, []);

  const close = useCallback((key: string) => {
    const popout = windowsRef.current.get(key);
    if (!popout) return;
    popout.win.close();
    const next = new Map(windowsRef.current);
    next.delete(key);
    update(next);
  }, [update]);

  const open = useCallback((key: string) => {
    const existing = windowsRef.current.get(key);
    if (existing && !existing.win.closed) {
      existing.win.focus();
      return;
    }
    const win = window.open(POPOUT_URL, "_blank", "popup,width=960,height=540");
    if (!win) {
      toast({
        title: t({
          id: "streamPopout.blocked",
          defaultMessage: "Your browser blocked the stream window. Allow popups and try again.",
        }),
        variant: "destructive",
      });
      return;
    }
    update(new Map(windowsRef.current).set(key, { win, root: null }));
  }, [update]);

  // Polled: a window's own load and close events are lost across its navigation,
  // and reloading it replaces the root we draw into.
  const anyOpen = windows.size > 0;
  useEffect(() => {
    if (!anyOpen) return;
    const timer = window.setInterval(() => {
      const next = new Map<string, StreamPopoutWindow>();
      let changed = false;
      for (const [key, popout] of windowsRef.current) {
        const root = popout.win.closed ? null : popoutRoot(popout.win);
        if (popout.win.closed) {
          changed = true;
        } else if (root !== popout.root) {
          next.set(key, { win: popout.win, root });
          changed = true;
        } else {
          next.set(key, popout);
        }
      }
      if (changed) update(next);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [anyOpen, update]);

  // The windows are drawn from this page, so they go with the call and with the page.
  useEffect(() => {
    const closeAll = () => {
      for (const { win } of windowsRef.current.values()) win.close();
    };
    window.addEventListener("pagehide", closeAll);
    return () => {
      window.removeEventListener("pagehide", closeAll);
      closeAll();
    };
  }, []);

  const value = useMemo(() => ({ windows, open, close }), [windows, open, close]);
  return <StreamPopoutContext.Provider value={value}>{children}</StreamPopoutContext.Provider>;
}

/** Pops a stream's tile out into its own window, or closes that window. */
export function StreamPopoutButton({ streamKey, className }: { streamKey: string; className?: string }) {
  const popouts = useStreamPopouts();
  const intl = useIntl();
  if (!popouts || !supportsStreamPopout()) return null;
  const isOpen = popouts.windows.has(streamKey);
  const label = isOpen
    ? intl.formatMessage({ id: "streamPopout.close", defaultMessage: "Close stream window" })
    : intl.formatMessage({ id: "streamPopout.open", defaultMessage: "Open stream in its own window" });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => (isOpen ? popouts.close(streamKey) : popouts.open(streamKey))}
      className={cn(
        "absolute top-1.5 rounded-md bg-black/60 p-1 text-white/90 opacity-0 transition-opacity hover:bg-black/80 hover:text-white group-hover:opacity-100 focus-visible:opacity-100",
        isOpen && "opacity-100",
        className,
      )}
    >
      <PictureInPicture2 className="size-3.5" />
    </button>
  );
}

interface PoppableStream {
  key: string;
  /** Whose it is, when that is verified. */
  pubkey?: string;
  mediaTrack: MediaStreamTrack;
  /** The LiveKit track behind it, whose quality follows the sizes it is shown at. */
  remoteTrack?: RemoteVideoTrack;
  onStop?: () => void;
}

/** Draws every popped-out stream, and closes the window of one that is gone. */
function StreamPopoutViews({ streams }: { streams: readonly PoppableStream[] }) {
  const popouts = useStreamPopouts();
  const close = popouts?.close;
  const windows = popouts?.windows;

  const keys = streams.map((s) => s.key).join("|");
  useEffect(() => {
    if (!windows || !close) return;
    const live = new Set(keys.split("|"));
    for (const key of windows.keys()) if (!live.has(key)) close(key);
  }, [keys, windows, close]);

  return streams.map((stream) => {
    const popout = windows?.get(stream.key);
    if (!popout?.root) return null;
    return createPortal(<StreamPopoutView stream={stream} win={popout.win} />, popout.root, stream.key);
  });
}

function StreamPopoutView({ stream, win }: { stream: PoppableStream; win: Window }) {
  const { pubkey, mediaTrack, remoteTrack, onStop } = stream;
  const intl = useIntl();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const metadata = useAuthor(pubkey).data?.metadata;
  const name = useScopedDisplayName(pubkey, metadata);
  const title = pubkey
    ? intl.formatMessage({ id: "callStage.screenShareOf", defaultMessage: "{name}'s screen share" }, { name })
    : intl.formatMessage({ id: "callStage.screenShare", defaultMessage: "Screen share" });

  useEffect(() => {
    win.document.title = title;
  }, [win, title]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = new MediaStream([mediaTrack]);
    void video.play().catch(() => undefined);
    return () => {
      video.srcObject = null;
    };
  }, [mediaTrack]);

  // LiveKit judges visibility by the app's own window and pauses video when that is
  // hidden. Counting this window as picture-in-picture keeps the stream coming.
  useEffect(() => {
    if (!remoteTrack?.isAdaptiveStream) return;
    const doc = win.document;
    const visible = () => doc.visibilityState === "visible";
    const info: ElementInfo = {
      element: win,
      width: () => win.innerWidth,
      height: () => win.innerHeight,
      get visible() {
        return visible();
      },
      get pictureInPicture() {
        return visible();
      },
      visibilityChangedAt: 0,
      observe: () => {},
      stopObserving: () => {},
    };
    const onResize = () => info.handleResize?.();
    const onVisibility = () => {
      info.visibilityChangedAt = Date.now();
      info.handleVisibilityChanged?.();
    };
    remoteTrack.observeElementInfo(info);
    win.addEventListener("resize", onResize);
    doc.addEventListener("visibilitychange", onVisibility);
    return () => {
      win.removeEventListener("resize", onResize);
      doc.removeEventListener("visibilitychange", onVisibility);
      remoteTrack.stopObservingElementInfo(info);
    };
  }, [remoteTrack, win]);

  useEffect(() => {
    const doc = win.document;
    const onChange = () => setFullscreen(Boolean(doc.fullscreenElement));
    doc.addEventListener("fullscreenchange", onChange);
    return () => doc.removeEventListener("fullscreenchange", onChange);
  }, [win]);

  const toggleFullscreen = () => {
    const doc = win.document;
    const change = doc.fullscreenElement ? doc.exitFullscreen() : doc.documentElement.requestFullscreen();
    void change.catch((error) => console.warn("failed to change stream window fullscreen", error));
  };

  // Styled by stream-popout.html: the app's stylesheet isn't loaded in this window.
  return (
    <>
      <video ref={videoRef} autoPlay muted playsInline onDoubleClick={toggleFullscreen} />
      <div className="bar">
        <span className="name">{title}</span>
        {onStop && (
          <button type="button" onClick={onStop}>
            <EyeOff />
            <FormattedMessage id="callStage.stopWatching" defaultMessage="Stop watching" />
          </button>
        )}
        <button type="button" onClick={toggleFullscreen}>
          {fullscreen ? <Shrink /> : <Fullscreen />}
          {fullscreen
            ? intl.formatMessage({ id: "callStage.exitFullScreen", defaultMessage: "Exit full screen" })
            : intl.formatMessage({ id: "callStage.fullScreen", defaultMessage: "Full screen" })}
        </button>
      </div>
    </>
  );
}

function useP2pStreams(): PoppableStream[] {
  const { peers } = useIrohPeers();
  return peers.flatMap((p) => (p.screen ? [{ key: p2pStreamKey(p.pubkey), pubkey: p.pubkey, mediaTrack: p.screen }] : []));
}

/** The popped-out streams of a LiveKit call, peer-to-peer members' included. */
export function CallStreamPopouts() {
  const resolveIdentity = useVoiceIdentity();
  const { watching, stopWatching } = useScreenShareWatch();
  // A member the call stops letting show video loses the window too (CORD-04 §8).
  useSyncExternalStore(subscribeCallGate, callGateVersion);
  const p2p = useP2pStreams();
  const tracks = useTracks([{ source: Track.Source.ScreenShare, withPlaceholder: false }], { onlySubscribed: true });

  const streams = tracks.filter((ref): ref is TrackReference => Boolean(ref.publication)).flatMap((ref): PoppableStream[] => {
    const { identity, isLocal } = ref.participant;
    const track = ref.publication.track;
    const owner = streamOwnerKey(identity, resolveIdentity);
    const { pubkey, verified } = resolveIdentity(identity);
    if (isLocal || !track || !watching.has(owner) || !callShows(pubkey)) return [];
    return [{
      key: `${identity}:${ref.source}`,
      pubkey: verified ? pubkey : undefined,
      mediaTrack: track.mediaStreamTrack,
      remoteTrack: track instanceof RemoteVideoTrack ? track : undefined,
      onStop: () => stopWatching(owner),
    }];
  });
  return <StreamPopoutViews streams={[...streams, ...p2p]} />;
}

/** The popped-out streams of a call that is peer to peer alone. */
export function P2pStreamPopouts() {
  return <StreamPopoutViews streams={useP2pStreams()} />;
}
