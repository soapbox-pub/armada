import { ReplyContextLine, ReplyContextUnavailable, ReplyExcerpt, ReplyPreview, ReplyThumbnail } from "@/components/chat/ChatMessage";
import { useMediaHeld, useMediaUrlHold, useMessageRevealed } from "@/components/chat/mediaHold";
import { firstImageRef } from "@/components/chat/messageHelpers";
import { armExcerptHighlight } from "@/components/chat/replyExcerptDom";
import { useAuthor } from "@/hooks/useAuthor";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { excerptIn } from "@/lib/replyExcerpt";

import type { ChatMsg } from "@/components/chat/transport";

/**
 * "Replying to …" line for a parent the caller already resolved (Concord and
 * DMs; NIP-29 fetches in {@link GroupChat}). An unresolved parent still gets a
 * line, whose jump pages back to it. `excerpt` is the part the reply quotes
 * (its `excerpt` tag), shown only while the parent still says it.
 */
export function ReplyContext({
  parentId,
  parent,
  excerpt,
  onJump,
}: {
  parentId: string;
  parent: ChatMsg | undefined;
  excerpt?: string;
  onJump: (id: string) => void;
}) {
  const author = useAuthor(parent?.pubkey);
  const name = useScopedDisplayName(parent?.pubkey, author.data?.metadata);
  const revealed = useMessageRevealed(parent?.id);
  const held = useMediaHeld(parent?.pubkey) && !revealed;
  const holdsUrl = useMediaUrlHold(parent?.pubkey, parent?.id);
  if (!parent) return <ReplyContextUnavailable onClick={() => onJump(parentId)} />;
  const quoted = excerpt && excerptIn(parent.content, excerpt) ? excerpt : undefined;
  // A held parent's thumbnail would fetch exactly what its own row is holding.
  const ref = held || quoted ? undefined : firstImageRef(parent);
  const image = ref && !holdsUrl(ref.url) ? ref : undefined;
  return (
    <ReplyContextLine
      name={name}
      pubkey={parent.pubkey}
      preview={quoted
        ? <ReplyExcerpt text={quoted} />
        : <ReplyPreview content={parent.content} tags={held ? undefined : parent.tags} quotesBy={held ? undefined : parent.pubkey} hideMediaPlaceholder={!!image} />}
      thumbnail={image ? <ReplyThumbnail image={image} /> : undefined}
      onClick={() => {
        armExcerptHighlight(parent.id, quoted);
        onJump(parent.id);
      }}
    />
  );
}
