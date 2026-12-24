import { useCallback } from "react";

import { ReplyContextLine, ReplyPreview, ReplyThumbnail } from "@/components/chat/ChatMessage";
import { useMediaHeld, useMessageRevealed } from "@/components/chat/mediaHold";
import { firstImageRef } from "@/components/chat/messageHelpers";
import { flashRow } from "@/components/chat/rowFlash";
import { useAuthor } from "@/hooks/useAuthor";
import { useEvent } from "@/hooks/useEvent";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { nip29Body, nip29CommentParentOf } from "@/lib/nip29Threads";

import type { ChatMsg } from "@/components/chat/transport";

/**
 * NIP-29 reply context. A parent already in the loaded window renders with its
 * row, so a fresh reply never paints first and gains its context a fetch later.
 */
export function ReplyContext({
  eventId,
  parent,
  relayUrl,
  onJump,
}: {
  eventId: string;
  parent: ChatMsg | undefined;
  relayUrl: string;
  onJump: (id: string) => void;
}) {
  if (parent) return <ReplyContextFor event={parent} onJump={onJump} />;
  return <FetchedReplyContext eventId={eventId} relayUrl={relayUrl} onJump={onJump} />;
}

function FetchedReplyContext({ eventId, relayUrl, onJump }: { eventId: string; relayUrl: string; onJump: (id: string) => void }) {
  const { data: event } = useEvent(eventId, [relayUrl]);
  if (!event) return null;
  return <ReplyContextFor event={event} onJump={onJump} />;
}

function ReplyContextFor({ event, onJump }: { event: ChatMsg; onJump: (id: string) => void }) {
  const author = useAuthor(event.pubkey);
  const displayName = useScopedDisplayName(event.pubkey, author.data?.metadata);
  const image = firstImageRef(event);
  const revealed = useMessageRevealed(event.id);
  const held = useMediaHeld(event.pubkey) && !revealed;
  return (
    <ReplyContextLine
      name={displayName}
      pubkey={event.pubkey}
      preview={<ReplyPreview content={nip29Body(event)} tags={event.tags} quotesBy={held ? undefined : event.pubkey} hideMediaPlaceholder={!!image} />}
      thumbnail={image ? <ReplyThumbnail image={image} /> : undefined}
      onClick={() => onJump(event.id)}
    />
  );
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
          onJump={(id) => {
            const row = document.querySelector<HTMLElement>(`[data-scroll-anchor="reply:${CSS.escape(id)}"]`);
            if (row) flashRow(row, true);
          }}
        />
      </div>
    );
  }, [rootId, threadRepliesFor, relayUrl]);
}
