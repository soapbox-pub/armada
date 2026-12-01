import { useLocalParticipant } from "@livekit/components-react";
import {
  Hand,
  Info,
  Loader2,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  RefreshCw,
  Settings2,
  Smile,
  Video,
  VideoOff,
  VolumeX,
} from "lucide-react";
import { Track } from "livekit-client";
import { useEffect, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCallSignals } from "@/contexts/CallSignalsContext";
import { useCall } from "@/hooks/useCall";
import { toast } from "@/hooks/useToast";
import { common, defineMessage, FormattedMessage, t, useIntl } from "@/i18n";
import { ToastAction } from "@/components/ui/toast";
import { playLeaveSound } from "@/lib/callSounds";
import {
  applyPublishedScreenShareQuality,
  installScreenShareCodecPreferences,
  isScreenShareAudioSourceFailure,
  isScreenShareSwitchPartialFailure,
  switchPublishedScreenShare,
} from "@/lib/screenShare";
import {
  formatScreenShareQuality,
  getScreenShareQuality,
  normalizeScreenShareQuality,
  rememberScreenShareQuality,
  screenShareCaptureOptions,
  screenShareDisplayMediaOptions,
  screenSharePublishOptions,
  type ScreenShareQuality,
} from "@/lib/screenShareQuality";
import { consumeOwnAudioDrop, describeOwnAudioDrop } from "@/lib/screenShareOwnAudio";
import { cn } from "@/lib/utils";
import { useMicToggle } from "@/hooks/useMicToggle";
import { ScreenShareQualityDialog } from "@/components/chat/ScreenShareQualityDialog";
import { ScreenShareDiagnosticsDialog } from "@/components/chat/ScreenShareDiagnosticsDialog";
import {
  desktopScreenCaptureAccessStatus,
  openDesktopScreenCaptureSettings,
} from "@/lib/desktop";

/**
 * Shared in-call control buttons for both the call-control bar and the video
 * pane, so they never drift apart. Must render inside a `LiveKitRoom`.
 */

const supportsScreenShare =
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

const sharingWithoutAudio = defineMessage({ id: "callControls.sharingWithoutAudio", defaultMessage: "Sharing without audio" });
const shareWithoutAudio = defineMessage({ id: "callControls.shareWithoutAudio", defaultMessage: "Share without audio" });

const CTRL = "inline-flex items-center justify-center rounded-md size-8 touch:size-11 shrink-0 transition-colors";

export function MicButton({ className }: { className?: string }) {
  const { isMicrophoneEnabled, pushToTalk, toggle } = useMicToggle();
  const intl = useIntl();
  const label = pushToTalk.ready
    ? pushToTalk.pressed
      ? intl.formatMessage({ id: "callControls.talking", defaultMessage: "Talking. Click to mute and stop push to talk" })
      : pushToTalk.bindingLabel
        ? intl.formatMessage({ id: "callControls.holdToTalk", defaultMessage: "Hold {key} to talk" }, { key: pushToTalk.bindingLabel })
        : intl.formatMessage({ id: "callControls.holdShortcutToTalk", defaultMessage: "Hold your shortcut to talk" })
    : isMicrophoneEnabled
      ? intl.formatMessage({ id: "callControls.muteMic", defaultMessage: "Mute microphone" })
      : intl.formatMessage({ id: "callControls.unmuteMic", defaultMessage: "Unmute microphone" });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={toggle}
      className={cn(
        CTRL,
        isMicrophoneEnabled
          ? "bg-foreground/10 text-foreground hover:bg-foreground/20"
          : "bg-destructive/20 text-destructive hover:bg-destructive/30",
        className,
      )}
    >
      {isMicrophoneEnabled ? <Mic className="size-4" /> : <MicOff className="size-4" />}
    </button>
  );
}

export function CameraButton({ className }: { className?: string }) {
  const { localParticipant, isCameraEnabled } = useLocalParticipant();
  const intl = useIntl();
  const label = isCameraEnabled
    ? intl.formatMessage({ id: "callControls.cameraOff", defaultMessage: "Turn off camera" })
    : intl.formatMessage({ id: "callControls.cameraOn", defaultMessage: "Turn on camera" });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        void localParticipant
          .setCameraEnabled(!isCameraEnabled)
          .catch((err) => console.warn("failed to toggle camera", err));
      }}
      className={cn(
        CTRL,
        isCameraEnabled
          ? "bg-foreground/10 text-foreground hover:bg-foreground/20"
          : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10",
        className,
      )}
    >
      {isCameraEnabled ? <Video className="size-4" /> : <VideoOff className="size-4" />}
    </button>
  );
}

export function ScreenShareButton({
  className,
  portalContainer,
}: {
  className?: string;
  portalContainer?: HTMLElement;
}) {
  const { localParticipant, isScreenShareEnabled } = useLocalParticipant();
  const { enabled: endToEndEncrypted, hevcScreenShare } = useCallSignals();
  const [qualityOpen, setQualityOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const intl = useIntl();
  const customHevcAvailable = Boolean(hevcScreenShare?.capability?.available);
  const customHevcActive = Boolean(hevcScreenShare?.active);
  const shareActive = isScreenShareEnabled || customHevcActive;
  const screenSharePublication = localParticipant.getTrackPublication(Track.Source.ScreenShare);
  // A share publishing video with no audio is silent; surface it. LiveKit path
  // only; the custom H.265 publisher carries audio separately.
  const screenShareAudioMissing =
    isScreenShareEnabled &&
    !customHevcActive &&
    !localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
  useEffect(
    () => installScreenShareCodecPreferences(localParticipant, { endToEndEncrypted }),
    [endToEndEncrypted, localParticipant],
  );
  if (!supportsScreenShare) return null;

  const handleCapturePermission = async (error: unknown): Promise<boolean> => {
    if (!(error instanceof Error) || error.name !== "NotAllowedError") return false;
    // Cancel and denial are the same DOMException outside macOS; log, don't toast.
    console.warn("screen capture was not permitted", error);
    const status = await desktopScreenCaptureAccessStatus();
    if (status === "denied" || status === "restricted") {
      toast({
        title: t({ id: "callControls.screenPermissionTitle", defaultMessage: "Screen Recording permission required" }),
        description: t({
          id: "callControls.screenPermissionDescription",
          defaultMessage: "Allow Armada in macOS Privacy & Security, then try sharing again.",
        }),
        variant: "destructive",
        action: (
          <ToastAction
            altText={t({ id: "callControls.openScreenSettings", defaultMessage: "Open Screen Recording settings" })}
            onClick={() => void openDesktopScreenCaptureSettings()}
          >
            {t(common.settings)}
          </ToastAction>
        ),
      });
    }
    return true;
  };

  const acquireCustomHevc = async (quality: ScreenShareQuality): Promise<MediaStream> => {
    if (!hevcScreenShare || !customHevcAvailable) {
      throw new Error(
        hevcScreenShare?.capability?.reason ||
          t({ id: "callControls.hevcUnavailable", defaultMessage: "The Linux H.265 encoder is unavailable." }),
      );
    }
    // Same trusted picker/audio wrapper as the LiveKit path; only encoding differs.
    return navigator.mediaDevices.getDisplayMedia(screenShareDisplayMediaOptions(quality));
  };

  const applyQuality = (
    value: ScreenShareQuality,
    options?: { rememberAs?: ScreenShareQuality },
  ) => {
    if (working) return;
    setWorking(true);
    const quality = normalizeScreenShareQuality({
      ...value,
      ...(value.codec === "h265" && customHevcAvailable ? { delivery: "full" as const } : {}),
    });
    void (async () => {
      if (quality.codec === "h265" && customHevcAvailable) {
        const stream = await acquireCustomHevc(quality);
        // Start the replacement before retiring LiveKit's share, so a failed
        // transition leaves the old share running.
        await hevcScreenShare!.start(stream, quality);
        if (isScreenShareEnabled) {
          try {
            await localParticipant.setScreenShareEnabled(false, { audio: true });
          } catch (error) {
            try {
              await hevcScreenShare!.stop();
            } catch {
              // The transition error below is more useful; the shell also tears down on stream end.
            }
            throw new Error(
              t(
                {
                  id: "callControls.hevcRetireFailed",
                  defaultMessage: "The H.265 sender started, but the previous share could not be retired. The previous share remains active: {error}",
                },
                { error: error instanceof Error ? error.message : String(error) },
              ),
            );
          }
        }
        return;
      }
      if (customHevcActive) {
        await localParticipant.setScreenShareEnabled(
          true,
          screenShareCaptureOptions(quality),
          screenSharePublishOptions(quality),
        );
        await hevcScreenShare?.stop();
        return;
      }
      if (!isScreenShareEnabled) {
        await localParticipant.setScreenShareEnabled(
          true,
          screenShareCaptureOptions(quality),
          screenSharePublishOptions(quality),
        );
        return;
      }
      await applyPublishedScreenShareQuality(localParticipant, quality);
    })()
      .then(() => {
        // `rememberAs` keeps a per-surface audio-off retry from persisting
        // `captureAudio: false` globally (the preference isn't surface-scoped).
        rememberScreenShareQuality(options?.rememberAs ?? quality);
        // Audio not confirmed free of the call's own playback is dropped
        // (screenShareOwnAudio.ts); say so.
        const dropped = consumeOwnAudioDrop();
        if (dropped) {
          toast({ title: t(sharingWithoutAudio), description: describeOwnAudioDrop(dropped) });
        } else if (shareActive) {
          toast({
            title: t({ id: "callControls.qualityUpdated", defaultMessage: "Screen share quality updated" }),
            description: formatScreenShareQuality(quality),
          });
        }
      })
      .catch(async (error) => {
        // A failed apply must not explain a later success.
        consumeOwnAudioDrop();
        if (await handleCapturePermission(error)) return;
        console.warn("failed to update screen share quality", error);
        // Windows/Chromium fails the WHOLE capture when it can't open the surface's
        // audio endpoint; offer retry with audio off.
        if (quality.captureAudio && isScreenShareAudioSourceFailure(error)) {
          toast({
            title: t({ id: "callControls.audioFailedTitle", defaultMessage: "Couldn't share screen audio" }),
            description: t({
              id: "callControls.audioFailedDescription",
              defaultMessage: "This screen or window has no audio Armada can capture. Share without audio instead?",
            }),
            variant: "destructive",
            action: (
              <ToastAction
                altText={t(shareWithoutAudio)}
                onClick={() =>
                  applyQuality({ ...quality, captureAudio: false }, { rememberAs: quality })
                }
              >
                {t(shareWithoutAudio)}
              </ToastAction>
            ),
          });
          return;
        }
        toast({
          title: t({ id: "callControls.qualityFailedTitle", defaultMessage: "Couldn't update screen share quality" }),
          description:
            error instanceof Error
              ? error.message
              : t({ id: "callControls.qualityFailedDescription", defaultMessage: "The new quality could not be applied." }),
          variant: "destructive",
        });
      })
      .finally(() => setWorking(false));
  };
  const stopShare = () => {
    if (customHevcActive) {
      void hevcScreenShare?.stop().catch((error) =>
        console.warn("failed to stop H.265 screen share", error),
      );
    } else {
      void localParticipant
        .setScreenShareEnabled(false, { audio: true })
        .catch((error) => console.warn("failed to stop screen share", error));
    }
  };
  const switchShare = async () => {
    if (working) return;
    setWorking(true);
    try {
      const quality = getScreenShareQuality();
      if (customHevcActive && hevcScreenShare) {
        const stream = await acquireCustomHevc(quality);
        await hevcScreenShare.start(stream, quality);
      } else {
        await switchPublishedScreenShare(localParticipant, quality);
      }
      const dropped = consumeOwnAudioDrop();
      if (dropped) {
        toast({ title: t(sharingWithoutAudio), description: describeOwnAudioDrop(dropped) });
      }
    } catch (error) {
      consumeOwnAudioDrop();
      if (await handleCapturePermission(error)) return;
      console.warn("failed to switch screen share", error);
      toast({
        title: t({ id: "callControls.switchFailedTitle", defaultMessage: "Couldn't switch the screen share" }),
        // Once the video swap lands the new source is published, so only an earlier
        // failure leaves the previous share up.
        description: customHevcActive || isScreenShareSwitchPartialFailure(error)
          ? error instanceof Error
            ? error.message
            : t({
              id: "callControls.switchHevcStopped",
              defaultMessage: "The previous H.265 share stopped while the replacement was starting.",
            })
          : t({ id: "callControls.switchStillActive", defaultMessage: "Your existing share is still active. Please try again." }),
        variant: "destructive",
      });
    } finally {
      setWorking(false);
    }
  };

  const optionsLabel = screenShareAudioMissing
    ? intl.formatMessage({ id: "callControls.shareOptionsNoAudio", defaultMessage: "Screen share options (audio not captured)" })
    : intl.formatMessage({ id: "callControls.shareOptions", defaultMessage: "Screen share options" });

  if (!shareActive) {
    const shareLabel = intl.formatMessage({ id: "callControls.shareScreen", defaultMessage: "Share screen" });
    return (
      <>
        <button
          type="button"
          aria-label={shareLabel}
          title={shareLabel}
          disabled={working}
          onClick={() => setQualityOpen(true)}
          className={cn(
            CTRL,
            "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 disabled:opacity-60",
            className,
          )}
        >
          {working ? <Loader2 className="size-4 animate-spin" /> : <MonitorUp className="size-4" />}
        </button>
        <ScreenShareQualityDialog
          open={qualityOpen}
          portalContainer={portalContainer}
          active={false}
          participant={localParticipant}
          endToEndEncrypted={endToEndEncrypted}
          customHevcAvailable={customHevcAvailable}
          nativeHevcStatus={hevcScreenShare?.status}
          onOpenChange={setQualityOpen}
          onConfirm={applyQuality}
        />
      </>
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={optionsLabel}
            title={optionsLabel}
            disabled={working}
            className={cn(
              CTRL,
              "relative bg-primary/20 text-primary hover:bg-primary/30 disabled:opacity-60",
              className,
            )}
          >
            {working ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <MonitorUp className="size-4" />
            )}
            {screenShareAudioMissing && !working && (
              <span
                aria-hidden
                className="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-background text-destructive"
              >
                <VolumeX className="size-2.5" />
              </span>
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-56"
          portalContainer={portalContainer}
        >
          <DropdownMenuItem onSelect={() => setQualityOpen(true)}>
            <Settings2 className="size-4" />
            <FormattedMessage id="callControls.quality" defaultMessage="Screen share quality" />
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDetailsOpen(true)}>
            <Info className="size-4" />
            <FormattedMessage id="callControls.streamDetails" defaultMessage="Stream details" />
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void switchShare()}>
            <RefreshCw className="size-4" />
            <FormattedMessage id="callControls.switchShare" defaultMessage="Switch screen or audio" />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={stopShare}
          >
            <MonitorOff className="size-4" />
            <FormattedMessage id="callControls.stopSharing" defaultMessage="Stop sharing" />
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ScreenShareQualityDialog
        open={qualityOpen}
        portalContainer={portalContainer}
        active
        participant={localParticipant}
        endToEndEncrypted={endToEndEncrypted}
        customHevcAvailable={customHevcAvailable}
        nativeHevcStatus={hevcScreenShare?.status}
        onOpenChange={setQualityOpen}
        onConfirm={applyQuality}
      />
      <ScreenShareDiagnosticsDialog
        open={detailsOpen}
        portalContainer={portalContainer}
        track={screenSharePublication?.videoTrack}
        audioTrack={localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.audioTrack}
        encrypted={customHevcActive ? true : screenSharePublication?.isEncrypted}
        participantName={intl.formatMessage({ id: "callControls.you", defaultMessage: "you" })}
        nativeHevcStatus={customHevcActive ? hevcScreenShare?.status : undefined}
        onOpenChange={setDetailsOpen}
      />
    </>
  );
}

export function LeaveButton({ className }: { className?: string }) {
  const { leaveCall } = useCall();
  const intl = useIntl();
  const label = intl.formatMessage({ id: "callControls.leave", defaultMessage: "Leave call" });
  return (
    <button
      type="button"
      // Chirp inside the gesture; the room disconnects on unmount, after the DM hang-up is sent.
      onClick={() => {
        playLeaveSound();
        leaveCall();
      }}
      aria-label={label}
      title={label}
      className={cn(CTRL, "bg-destructive text-destructive-foreground hover:bg-destructive/90", className)}
    >
      <PhoneOff className="size-4" />
    </button>
  );
}

/** Raise / lower your hand (Concord calls only); renders nothing elsewhere. */
export function RaiseHandButton({ className }: { className?: string }) {
  const { enabled, myHandRaised, toggleHand } = useCallSignals();
  const intl = useIntl();
  if (!enabled) return null;
  const label = myHandRaised
    ? intl.formatMessage({ id: "callControls.lowerHand", defaultMessage: "Lower hand" })
    : intl.formatMessage({ id: "callControls.raiseHand", defaultMessage: "Raise hand" });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={myHandRaised}
      onClick={toggleHand}
      className={cn(
        CTRL,
        myHandRaised
          ? "bg-warning/25 text-warning hover:bg-warning/35"
          : "bg-foreground/10 text-foreground hover:bg-foreground/20",
        className,
      )}
    >
      <Hand className="size-4" />
    </button>
  );
}

/** Quick in-call reactions; kept small since they ride a size-bounded presence tag (see voice.ts). */
const QUICK_EMOJI = ["👍", "❤️", "😂", "🎉", "😮", "😢", "🙏", "👏"] as const;

/** Emoji-reaction tray (Concord calls only); renders nothing elsewhere. */
export function ReactionsMenu({
  className,
  portalContainer,
}: {
  className?: string;
  portalContainer?: HTMLElement;
}) {
  const { enabled, sendReaction } = useCallSignals();
  const [open, setOpen] = useState(false);
  const intl = useIntl();
  if (!enabled) return null;
  const reactionsLabel = intl.formatMessage({ id: "callControls.reactions", defaultMessage: "Reactions" });
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={reactionsLabel}
          title={reactionsLabel}
          className={cn(CTRL, "bg-foreground/10 text-foreground hover:bg-foreground/20", className)}
        >
          <Smile className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto p-2"
        portalContainer={portalContainer}
      >
        <div className="grid grid-cols-4 gap-1">
          {QUICK_EMOJI.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={intl.formatMessage({ id: "callControls.react", defaultMessage: "React {emoji}" }, { emoji })}
              onClick={() => {
                sendReaction(emoji);
                setOpen(false);
              }}
              className="flex size-10 touch:size-12 items-center justify-center rounded-md font-emoji text-2xl leading-none hover:bg-foreground/10 active:scale-95 transition-transform"
            >
              {emoji}
            </button>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
