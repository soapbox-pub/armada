import { CalendarClock, CalendarDays, Clock, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";

import { EventDetailDialog } from "@/components/chat/CalendarEventCard";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FormattedMessage, useIntl } from "@/i18n";
import { type CalendarEvent, type CalendarTransport, formatCalendarEventWhen, isUpcoming, KIND_CALENDAR_TIME } from "@/lib/calendar";
import { cn } from "@/lib/utils";

function EventRow({
  event,
  canModerate,
  onOpen,
  onDelete,
}: {
  event: CalendarEvent;
  canModerate: boolean;
  onOpen: (event: CalendarEvent) => void;
  onDelete: (event: CalendarEvent) => void;
}) {
  const past = !isUpcoming(event);
  const intl = useIntl();
  const deleteLabel = intl.formatMessage({ id: "calendarEventsBar.deleteEvent", defaultMessage: "Delete event" });
  return (
    <div className="group/event flex items-start gap-2 min-w-0 rounded-md px-2 py-1.5 hover:bg-secondary/60">
      <div className={cn("mt-0.5 shrink-0 text-amber-500", past && "text-muted-foreground")}>
        {event.kind === KIND_CALENDAR_TIME ? <Clock className="size-4" /> : <CalendarDays className="size-4" />}
      </div>
      <button
        type="button"
        onClick={() => onOpen(event)}
        className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
      >
        <span className={cn("text-xs font-semibold text-foreground truncate max-w-full", past && "text-muted-foreground")}>
          {event.title}
        </span>
        <span className="text-2xs text-muted-foreground truncate max-w-full">
          {formatCalendarEventWhen(event)}
        </span>
      </button>
      <Button
        variant="ghost"
        size="sm"
        className="h-8 touch:h-11 shrink-0 px-2 touch:px-3 text-2xs text-muted-foreground hover:text-primary"
        onClick={() => onOpen(event)}
      >
        <FormattedMessage id="calendarEventsBar.rsvp" defaultMessage="RSVP" />
      </Button>
      {canModerate && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={deleteLabel}
              className="size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-destructive opacity-0 group-hover/event:opacity-100 touch:opacity-100 focus-visible:opacity-100 transition-opacity"
              onClick={() => onDelete(event)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{deleteLabel}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

interface CalendarEventsBarProps {
  open: boolean;
  calendar: CalendarTransport;
  onClose: () => void;
  onCreate: () => void;
  onDelete: (event: CalendarEvent) => void;
}

/**
 * Bar below the channel header listing calendar events (mirrors
 * PinnedMessagesBar); admins/mods create and delete. Transport-agnostic.
 */
export function CalendarEventsBar({
  open,
  calendar,
  onClose,
  onCreate,
  onDelete,
}: CalendarEventsBarProps) {
  const { events, canModerate } = calendar;
  const [detail, setDetail] = useState<CalendarEvent | undefined>(undefined);
  const intl = useIntl();

  // Upcoming soonest first (pre-sorted), then past most recent first.
  const upcoming = events.filter((e) => isUpcoming(e));
  const past = events.filter((e) => !isUpcoming(e)).reverse();
  const ordered = [...upcoming, ...past];

  const expanded = open;

  return (
    <>
      <div
        className={cn(
          "shrink-0 mx-gutter overflow-hidden transition-all duration-300 ease-in-out",
          expanded ? "mt-stack max-h-80 opacity-100" : "mt-0 max-h-0 opacity-0",
        )}
        aria-hidden={!expanded}
      >
        <div className="clip-corner-lg bg-chrome px-3 py-2.5">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wide text-muted-foreground/80">
              <CalendarClock className="size-3 text-amber-500" />
              <FormattedMessage id="calendarEventsBar.events" defaultMessage="Events" />
            </span>
            <div className="flex items-center gap-1">
              {canModerate && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 touch:h-11 gap-1 px-2 touch:px-3 text-2xs text-muted-foreground hover:text-primary"
                  onClick={onCreate}
                >
                  <Plus className="size-3.5" />
                  <FormattedMessage id="calendarEventsBar.newEvent" defaultMessage="New event" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label={intl.formatMessage({ id: "calendarEventsBar.close", defaultMessage: "Close events" })}
                className="size-8 touch:size-11 text-muted-foreground"
                onClick={onClose}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
          <div className="max-h-60 overflow-y-auto space-y-0.5 pr-0.5">
            {ordered.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                {canModerate ? (
                  <FormattedMessage id="calendarEventsBar.emptyModerator" defaultMessage="No events scheduled. Create one above." />
                ) : (
                  <FormattedMessage id="calendarEventsBar.empty" defaultMessage="No events scheduled." />
                )}
              </p>
            ) : (
              ordered.map((event) => (
                <EventRow
                  key={`${event.kind}:${event.event.pubkey}:${event.identifier}`}
                  event={event}
                  canModerate={canModerate}
                  onOpen={setDetail}
                  onDelete={onDelete}
                />
              ))
            )}
          </div>
        </div>
      </div>

      <EventDetailDialog
        calendar={calendar}
        event={detail}
        open={Boolean(detail)}
        onOpenChange={(o) => { if (!o) setDetail(undefined); }}
      />
    </>
  );
}
