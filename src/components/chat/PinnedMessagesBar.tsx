import { Pin, X } from "lucide-react";

import { DisplayName } from "@/components/DisplayName";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAuthor } from "@/hooks/useAuthor";
import { useAddrEvent, useEvent } from "@/hooks/useEvent";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { parseAddrPinRef, type PinAddr } from "@/lib/nip29";
import { nip29Body } from "@/lib/nip29Threads";
import { cn } from "@/lib/utils";
import { defineMessages, FormattedMessage, useIntl } from "@/i18n";

function previewText(content: string): string {
  return content.replace(/https?:\/\/\S+/g, "📎").trim() || "📎";
}

function PinnedRow({
  eventId,
  relayUrl,
  canModerate,
  onJump,
  onUnpin,
}: {
  eventId: string;
  relayUrl: string;
  canModerate: boolean;
  onJump: (id: string) => void;
  onUnpin: (ref: string) => void;
}) {
  const intl = useIntl();
  const { data: event } = useEvent(eventId, [relayUrl]);
  const author = useAuthor(event?.pubkey);
  const scopedName = useScopedDisplayName(event?.pubkey, author.data?.metadata);
  const displayName = event ? scopedName : "";
  const preview = event ? previewText(nip29Body(event)) : intl.formatMessage({ id: "pinnedMessagesBar.pinnedMessage", defaultMessage: "Pinned message" });

  return (
    <div className="group/pin flex items-start gap-2 min-w-0 clip-corner px-2 py-1.5 hover:bg-secondary/60">
      <button
        type="button"
        onClick={() => onJump(eventId)}
        className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
      >
        {event && (
          <span className="text-2xs font-semibold text-primary truncate max-w-full">
            <DisplayName pubkey={event.pubkey} name={displayName} />
          </span>
        )}
        <span className="text-xs text-muted-foreground line-clamp-2 break-words">
          {preview}
        </span>
      </button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 touch:h-11 shrink-0 px-2 touch:px-3 text-2xs text-muted-foreground hover:text-primary"
            onClick={() => onJump(eventId)}
          >
            <FormattedMessage id="pinnedMessagesBar.jump" defaultMessage="Jump" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <FormattedMessage id="pinnedMessagesBar.jumpToMessage" defaultMessage="Jump to message" />
        </TooltipContent>
      </Tooltip>
      {canModerate && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={intl.formatMessage({ id: "pinnedMessagesBar.unpinMessage", defaultMessage: "Unpin message" })}
          className="h-8 touch:h-11 shrink-0 px-2 touch:px-3 text-2xs touch:text-xs text-muted-foreground hover:text-destructive opacity-0 group-hover/pin:opacity-100 touch:opacity-100 focus-visible:opacity-100 transition-opacity"
          onClick={() => onUnpin(eventId)}
        >
          <FormattedMessage id="pinnedMessagesBar.unpin" defaultMessage="Unpin" />
        </Button>
      )}
    </div>
  );
}

const ADDR_PIN_LABELS = defineMessages({
  article: { id: "pinnedMessagesBar.kind.article", defaultMessage: "Article" },
  wiki: { id: "pinnedMessagesBar.kind.wiki", defaultMessage: "Wiki page" },
  calendar: { id: "pinnedMessagesBar.kind.calendar", defaultMessage: "Calendar event" },
  other: { id: "pinnedMessagesBar.kind.other", defaultMessage: "Kind {kind}" },
});

function addrPinLabel(kind: number) {
  switch (kind) {
    case 30023:
      return ADDR_PIN_LABELS.article;
    case 30818:
      return ADDR_PIN_LABELS.wiki;
    case 31922:
    case 31923:
      return ADDR_PIN_LABELS.calendar;
    default:
      return ADDR_PIN_LABELS.other;
  }
}

/** An addressable (`a`-tag) pin, e.g. a long-form post; not a timeline message, so no jump. */
function PinnedAddrRow({
  pinRef,
  addr,
  relayUrl,
  canModerate,
  onUnpin,
}: {
  pinRef: string;
  addr: PinAddr;
  relayUrl: string;
  canModerate: boolean;
  onUnpin: (ref: string) => void;
}) {
  const intl = useIntl();
  const { data: event } = useAddrEvent(addr, [relayUrl]);
  const author = useAuthor(event?.pubkey);
  const scopedName = useScopedDisplayName(event?.pubkey, author.data?.metadata);
  const title = event?.tags.find(([n]) => n === "title")?.[1];
  const preview = event ? title || previewText(event.content) : intl.formatMessage({ id: "pinnedMessagesBar.pinnedEvent", defaultMessage: "Pinned event" });

  return (
    <div className="group/pin flex items-start gap-2 min-w-0 clip-corner px-2 py-1.5 hover:bg-secondary/60">
      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="flex max-w-full items-center gap-1.5">
          <span className="shrink-0 text-3xs font-semibold uppercase tracking-wide text-amber-500/90">
            {intl.formatMessage(addrPinLabel(addr.kind), { kind: addr.kind })}
          </span>
          {event && (
            <span className="text-2xs font-semibold text-primary truncate">
              <DisplayName pubkey={event.pubkey} name={scopedName} />
            </span>
          )}
        </span>
        <span className="text-xs text-muted-foreground line-clamp-2 break-words">
          {preview}
        </span>
      </div>
      {canModerate && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={intl.formatMessage({ id: "pinnedMessagesBar.unpinEvent", defaultMessage: "Unpin event" })}
          className="h-8 touch:h-11 shrink-0 px-2 touch:px-3 text-2xs touch:text-xs text-muted-foreground hover:text-destructive opacity-0 group-hover/pin:opacity-100 touch:opacity-100 focus-visible:opacity-100 transition-opacity"
          onClick={() => onUnpin(pinRef)}
        >
          <FormattedMessage id="pinnedMessagesBar.unpin" defaultMessage="Unpin" />
        </Button>
      )}
    </div>
  );
}

interface PinnedMessagesBarProps {
  open: boolean;
  pinnedRefs: string[];
  relayUrl: string;
  canModerate: boolean;
  onJump: (id: string) => void;
  onUnpin: (ref: string) => void;
  onClose: () => void;
}

/** Bar below the channel header listing pinned messages; collapses to zero when empty. */
export function PinnedMessagesBar({
  open,
  pinnedRefs,
  relayUrl,
  canModerate,
  onJump,
  onUnpin,
  onClose,
}: PinnedMessagesBarProps) {
  const intl = useIntl();
  const expanded = open && pinnedRefs.length > 0;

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
            <FormattedMessage id="pinnedMessagesBar.title" defaultMessage="Pinned messages" />
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={intl.formatMessage({ id: "pinnedMessagesBar.close", defaultMessage: "Close pinned messages" })}
            className="size-8 touch:size-11 text-muted-foreground"
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </div>
        <div className="max-h-56 overflow-y-auto space-y-0.5 pr-0.5">
          {pinnedRefs.map((ref) => {
            const addr = parseAddrPinRef(ref);
            return addr ? (
              <PinnedAddrRow
                key={ref}
                pinRef={ref}
                addr={addr}
                relayUrl={relayUrl}
                canModerate={canModerate}
                onUnpin={onUnpin}
              />
            ) : (
              <PinnedRow
                key={ref}
                eventId={ref}
                relayUrl={relayUrl}
                canModerate={canModerate}
                onJump={onJump}
                onUnpin={onUnpin}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
