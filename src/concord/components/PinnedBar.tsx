import { Loader2, Lock, Pin, ShieldCheck, X } from "lucide-react";

import { TimeAgo } from "@/components/TimeAgo";
import { DisplayName } from "@/components/DisplayName";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCallback, useMemo, useState } from "react";

import { Lightbox } from "@/components/chat/Lightbox";
import { PinAttachments } from "@/concord/components/PinAttachments";
import { pinImageRefs } from "@/concord/lib/pinAttachments";
import { useAuthor } from "@/hooks/useAuthor";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { cn } from "@/lib/utils";
import { previewContent } from "@/concord/lib/postPoll";
import { FormattedMessage, useIntl } from "@/i18n";

/** What a row shows: a Concord {@link import("@/concord/lib/pins").VerifiedPin} or a DM's pinned message. */
export interface BarPin {
  rumorId: string;
  author: string;
  /** A Concord rumor's kind; absent on a DM's. */
  kind?: number;
  content: string;
  tags: string[][];
  createdAt: number;
  edited?: object;
  staleEdit?: boolean;
}

/** URLs dropped: attachments render inline below. */
function previewText(pin: BarPin): string {
  return (pin.kind === undefined ? pin.content : previewContent({ ...pin, kind: pin.kind })).replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
}

/** Everything comes from the verified proof, so it renders for members without the history. */
function PinRow({
  pin,
  proven,
  canUnpin,
  busy,
  onJump,
  onUnpin,
  onOpenImage,
}: {
  pin: BarPin;
  proven: boolean;
  canUnpin: boolean;
  busy: boolean;
  onJump?: (rumorId: string) => void;
  onUnpin: (rumorId: string) => void;
  onOpenImage: (indexWithinPin: number) => void;
}) {
  const author = useAuthor(pin.author);
  const name = useScopedDisplayName(pin.author, author.data?.metadata);
  // Jumping needs the message's epoch; members who can't derive it get no affordance (§7).
  const jumpable = Boolean(onJump);

  return (
    <div className="group/pin flex items-start gap-2 min-w-0 clip-corner px-2 py-1.5 hover:bg-secondary/60">
      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
      <button
        type="button"
        disabled={!jumpable}
        onClick={() => onJump?.(pin.rumorId)}
        className={cn("flex min-w-0 w-full flex-col items-start gap-0.5 text-left", !jumpable && "cursor-default")}
      >
        <span className="flex items-center gap-1.5 max-w-full">
          <span className="text-2xs font-semibold text-primary truncate">
            <DisplayName pubkey={pin.author} name={name} />
          </span>
          {proven && (
            <Tooltip>
              <TooltipTrigger asChild>
                <ShieldCheck className="size-3 shrink-0 text-success" />
              </TooltipTrigger>
              <TooltipContent className="max-w-56 text-xs">
                <FormattedMessage
                  id="pinnedBar.proven"
                  defaultMessage="Proven: this author signed exactly these words. Verified from the pin itself, with no history and no old keys."
                />
              </TooltipContent>
            </Tooltip>
          )}
          <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
            <TimeAgo timestamp={pin.createdAt} />
          </span>
          {pin.edited && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="shrink-0 text-3xs text-muted-foreground">
                  <FormattedMessage id="pinnedBar.edited" defaultMessage="(edited)" />
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-56 text-xs">
                {pin.staleEdit ? (
                  <FormattedMessage
                    id="pinnedBar.staleEdit"
                    defaultMessage="The author revised this. You can read the revision; members who joined later still see the original until an admin refreshes the pin."
                  />
                ) : (
                  <FormattedMessage
                    id="pinnedBar.provenEdit"
                    defaultMessage="The author revised this, and the revision is proven for everyone."
                  />
                )}
              </TooltipContent>
            </Tooltip>
          )}
        </span>
        {previewText(pin) && (
          <span className="text-xs text-muted-foreground line-clamp-2 break-words">
            {previewText(pin)}
          </span>
        )}
      </button>
      {/* Outside the jump button: they carry their own controls. */}
      <PinAttachments content={pin.content} tags={pin.tags} onOpenImage={onOpenImage} />
      </div>
      {canUnpin && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          className={cn("h-8 touch:h-11 shrink-0 px-2 touch:px-3 text-2xs touch:text-xs text-muted-foreground hover:text-destructive opacity-0 group-hover/pin:opacity-100 touch:opacity-100 focus-visible:opacity-100 transition-opacity", busy && "opacity-100")}
          onClick={() => onUnpin(pin.rumorId)}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <FormattedMessage id="pinnedBar.unpin" defaultMessage="Unpin" />}
        </Button>
      )}
    </div>
  );
}

/**
 * Pinned messages (CORD-04 §7); every row is fully verified. Pins sealed under
 * an epoch this member never held render as locked, not empty. A DM's pins
 * pass `proven={false}`: their proof is the conversation's own encryption.
 */
export function PinnedBar({
  open,
  pins,
  proven = true,
  dark = false,
  canUnpin,
  isUnpinning,
  staleEdits = 0,
  isRefreshingEdits = false,
  onRefreshEdits,
  onJump,
  onUnpin,
  onClose,
}: {
  open: boolean;
  pins: readonly BarPin[];
  proven?: boolean;
  dark?: boolean;
  canUnpin: boolean;
  isUnpinning: boolean;
  staleEdits?: number;
  isRefreshingEdits?: boolean;
  onRefreshEdits?: () => void;
  onJump?: (rumorId: string) => void;
  onUnpin: (rumorId: string) => void;
  onClose: () => void;
}) {
  const intl = useIntl();
  const expanded = open && (pins.length > 0 || dark);

  // One gallery for the whole bar so swipes cross pins.
  const galleryImages = useMemo(() => pins.flatMap((p) => pinImageRefs(p.content, p.tags)), [pins]);
  const galleryOffsets = useMemo(() => {
    const offsets: number[] = [];
    let running = 0;
    for (const p of pins) {
      offsets.push(running);
      running += pinImageRefs(p.content, p.tags).length;
    }
    return offsets;
  }, [pins]);
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const closeGallery = useCallback(() => setGalleryIndex(null), []);
  const nextImage = useCallback(
    () => setGalleryIndex((i) => (i === null ? null : (i + 1) % galleryImages.length)),
    [galleryImages.length],
  );
  const prevImage = useCallback(
    () => setGalleryIndex((i) => (i === null ? null : (i - 1 + galleryImages.length) % galleryImages.length)),
    [galleryImages.length],
  );

  return (
    <div
      className={cn(
        "shrink-0 mx-gutter overflow-hidden transition-all duration-300 ease-in-out",
        expanded ? "mt-stack max-h-72 opacity-100" : "mt-0 max-h-0 opacity-0",
      )}
      aria-hidden={!expanded}
    >
      <div className="clip-corner-lg bg-chrome px-3 py-2.5">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wide text-muted-foreground/80">
            <Pin className="size-3 text-amber-500" />
            <FormattedMessage id="pinnedBar.title" defaultMessage="Pinned messages" />
            {pins.length > 0 && <span className="tabular-nums text-muted-foreground/60">{pins.length}</span>}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={intl.formatMessage({ id: "pinnedBar.close", defaultMessage: "Close pinned messages" })}
            className="size-8 touch:size-11 text-muted-foreground"
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </div>
        {staleEdits > 0 && onRefreshEdits && (
          // The push is automatic (§7 Edits); the button only skips the wait or retries.
          <button
            type="button"
            disabled={isRefreshingEdits}
            onClick={onRefreshEdits}
            className="mb-1.5 flex w-full items-center gap-2 clip-corner-lg bg-foreground/5 px-2 py-1.5 text-left text-2xs text-muted-foreground disabled:opacity-60"
          >
            <Loader2 className={cn("size-3 shrink-0", isRefreshingEdits && "animate-spin")} />
            {isRefreshingEdits ? (
              <FormattedMessage
                id="pinnedBar.publishingRevision"
                defaultMessage="Publishing the revision so later members see it too…"
              />
            ) : (
              <FormattedMessage
                id="pinnedBar.staleEdits"
                defaultMessage="{count, plural, one {# pin edited. Publishing the revision shortly.} other {# pins edited. Publishing the revision shortly.}}"
                values={{ count: staleEdits }}
              />
            )}
            {!isRefreshingEdits && (
              <span className="ml-auto shrink-0 underline">
                <FormattedMessage id="pinnedBar.now" defaultMessage="Now" />
              </span>
            )}
          </button>
        )}
        {dark && pins.length === 0 ? (
          <p className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <Lock className="size-3.5 shrink-0" />
            <FormattedMessage
              id="pinnedBar.darkPins"
              defaultMessage="This channel has pins from before you joined. They were sealed with keys you don't hold. An admin can republish them to bring them back."
            />
          </p>
        ) : (
          <div className="max-h-56 overflow-y-auto space-y-0.5 pr-0.5">
            {pins.map((pin, i) => (
              <PinRow
                key={pin.rumorId}
                pin={pin}
                proven={proven}
                canUnpin={canUnpin}
                busy={isUnpinning}
                onJump={onJump}
                onUnpin={onUnpin}
                onOpenImage={(within) => setGalleryIndex(galleryOffsets[i] + within)}
              />
            ))}
          </div>
        )}
      </div>
      {galleryIndex !== null && galleryImages.length > 0 && (
        <Lightbox
          media={galleryImages}
          currentIndex={galleryIndex}
          onClose={closeGallery}
          onNext={nextImage}
          onPrev={prevImage}
        />
      )}
    </div>
  );
}
