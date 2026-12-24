import { memo, useCallback } from "react";

import { ReplyContextLine, ReplyExcerpt, ReplyPreview, ReplyThumbnail } from "@/components/chat/ChatMessage";
import { useMediaHeld, useMessageRevealed } from "@/components/chat/mediaHold";
import { firstImageRef } from "@/components/chat/messageHelpers";
import { armExcerptHighlight } from "@/components/chat/replyExcerptDom";
import { flashRow } from "@/components/chat/rowFlash";
import { useAuthor } from "@/hooks/useAuthor";
import { useEvent } from "@/hooks/useEvent";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { nip29Body, nip29CommentParentOf } from "@/lib/nip29Threads";
import { excerptIn } from "@/lib/replyExcerpt";

import type { ChatMsg } from "@/components/chat/transport";

/**
 * NIP-29 reply context. A parent already in the loaded window renders with its
 * row, so a fresh reply never paints first and gains its context a fetch later.
 */
export const ReplyContext = memo(function ReplyContext({
  eventId,
  parent,
  relayUrl,
  excerpt,
  onJump,
}: {
  eventId: string;
  parent: ChatMsg | undefined;
  relayUrl: string;
  /** The part of the parent the reply quotes, shown only while the parent still says it. */
  excerpt?: string;
  onJump: (id: string) => void;
}) {
  if (parent) return <ReplyContextFor event={parent} excerpt={excerpt} onJump={onJump} />;
  return <FetchedReplyContext eventId={eventId} relayUrl={relayUrl} excerpt={excerpt} onJump={onJump} />;
});

function FetchedReplyContext({ eventId, relayUrl, excerpt, onJump }: { eventId: string; relayUrl: string; excerpt?: string; onJump: (id: string) => void }) {
  const { data: event } = useEvent(eventId, [relayUrl]);
  if (!event) return null;
  return <ReplyContextFor event={event} excerpt={excerpt} onJump={onJump} />;
}

function ReplyContextFor({ event, excerpt, onJump }: { event: ChatMsg; excerpt?: string; onJump: (id: string) => void }) {
  const author = useAuthor(event.pubkey);
  const displayName = useScopedDisplayName(event.pubkey, author.data?.metadata);
  const body = nip29Body(event);
  const quoted = excerpt && excerptIn(body, excerpt) ? excerpt : undefined;
  const image = quoted ? undefined : firstImageRef(event);
  const revealed = useMessageRevealed(event.id);
  const held = useMediaHeld(event.pubkey) && !revealed;
  return (
    <ReplyContextLine
      name={displayName}
      pubkey={event.pubkey}
      preview={quoted
        ? <ReplyExcerpt text={quoted} />
        : <ReplyPreview content={body} tags={event.tags} quotesBy={held ? undefined : event.pubkey} hideMediaPlaceholder={!!image} />}
      thumbnail={image ? <ReplyThumbnail image={image} /> : undefined}
      onClick={() => {
        armExcerptHighlight(event.id, quoted);
        onJump(event.id);
      }}
    />
  );
}

/** Module-level, so each comment's memoized context keeps its props. */
function jumpToComment(id: string) {
  const row = document.querySelector<HTMLElement>(`[data-scroll-anchor="reply:${CSS.escape(id)}"]`);
  if (row) flashRow(row, true);
}

/** NIP-22 comments nest; the flat thread panel says above each which one it answers. */
export function useNip29CommentContext(
  rootId: string | undefined,
  threadRepliesFor: (rootId: string) => ChatMsg[],
  relayUrl: string,
) {
  return useCallback((reply: ChatMsg) => {
    const parentId = nip29CommentParentOf(reply);
    if (!parentId) return null;
    const siblings = rootId ? threadRepliesFor(rootId) : [];
    return (
      <div className="px-3">
        <ReplyContext
          eventId={parentId}
          parent={siblings.find((r) => r.id === parentId)}
          relayUrl={relayUrl}
          onJump={jumpToComment}
        />
      </div>
    );
  }, [rootId, threadRepliesFor, relayUrl]);
}
