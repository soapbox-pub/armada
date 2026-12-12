import { memo, useCallback, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

import { ChatMessage } from "@/components/chat/ChatMessage";
import { UndividedRowsContext } from "@/components/chat/undividedRows";
import { useIntl } from "@/i18n";

import type { ChatMsg, SendStatus } from "@/components/chat/transport";

/** An in-thread search result; selecting it jumps to the message in the timeline. */
export const DmSearchResult = memo(function DmSearchResult({
  event,
  highlight,
  canWrite,
  canModerate,
  sendStatus,
  nameBadge,
  onJumpTo,
}: {
  event: ChatMsg;
  highlight: string;
  canWrite: boolean;
  canModerate: boolean;
  sendStatus: SendStatus | undefined;
  nameBadge: ReactNode;
  onJumpTo: (id: string) => void;
}) {
  const intl = useIntl();
  const jump = useCallback(() => onJumpTo(event.id), [onJumpTo, event.id]);
  // The message's menus are portaled yet still React children, so their events
  // bubble here; only an event from the row's own DOM jumps.
  const onClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (e.currentTarget.contains(e.target as Node)) jump();
    },
    [jump],
  );
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        jump();
      }
    },
    [jump],
  );
  return (
    <div
      role="button"
      tabIndex={0}
      data-search-result={event.id}
      onClick={onClick}
      onKeyDown={onKeyDown}
      aria-label={intl.formatMessage({ id: "search.jumpToMessage", defaultMessage: "Jump to this message" })}
      className="relative isolate cursor-pointer before:absolute before:inset-0 before:-z-10 before:clip-corner-lg before:transition-colors before:content-[''] hover:before:bg-foreground/5"
    >
      <UndividedRowsContext.Provider value>
        <ChatMessage
          event={event}
          canWrite={canWrite}
          canModerate={canModerate}
          highlight={highlight}
          sendStatus={sendStatus}
          mentionHighlight={false}
          nameBadge={nameBadge}
          continuation={false}
          onJump={jump}
        />
      </UndividedRowsContext.Provider>
    </div>
  );
});
