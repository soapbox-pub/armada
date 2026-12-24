import { useCallback, useMemo } from "react";

import { useNip29CommentContext } from "@/components/chat/Nip29ReplyContext";
import { ThreadPanel } from "@/components/chat/ThreadPanel";
import { ChatScopeContext } from "@/contexts/ChatScopeContext";
import { useDeleteOwnMessage } from "@/hooks/useEditMessage";
import { useMarkNip29ThreadRead } from "@/hooks/useMarkNip29ThreadRead";
import { useGroupReactions } from "@/hooks/useReactions";
import { useGroupThreads, useSendThreadReply } from "@/hooks/useThread";
import { KIND_THREAD } from "@/lib/nip29";
import { nip29ThreadTitle } from "@/lib/nip29Threads";

import type { ChatMsg, ChatTransport } from "@/components/chat/transport";
import type { NostrRumor } from "@/lib/nostrRumor";

/**
 * One NIP-29 thread outside its channel's page (the inbox, the server's threads).
 * `groupId` is "" for a thread in no channel.
 */
export function Nip29ThreadDetail({ root, relayUrl, groupId, canWrite, onClose, onReplied, onDeleted }: {
  root: NostrRumor;
  relayUrl: string;
  groupId: string;
  canWrite: boolean;
  onClose: () => void;
  onReplied?: () => void;
  /** Allows deleting one's own messages; told once one is gone. */
  onDeleted?: (event: ChatMsg) => void;
}) {
  const { threadRepliesFor } = useGroupThreads(relayUrl, groupId, [root.id]);
  const replies = threadRepliesFor(root.id);
  useMarkNip29ThreadRead(root, replies);
  const replyIdsSig = replies.map((r) => r.id).join(",");
  const tallyIds = useMemo(
    () => [root.id, ...(replyIdsSig ? replyIdsSig.split(",") : [])],
    [root.id, replyIdsSig],
  );
  const targetOf = useCallback(
    (id: string) => (id === root.id ? root : threadRepliesFor(root.id).find((r) => r.id === id)),
    [root, threadRepliesFor],
  );
  const { reactionsFor } = useGroupReactions(relayUrl, groupId, tallyIds, { targetOf });
  // Memoized: every message row reads this context.
  const chatScope = useMemo(() => ({ kind: "nip29" as const, relayUrl, groupId }), [relayUrl, groupId]);
  const sendThreadReply = useSendThreadReply(relayUrl, groupId);
  const { mutateAsync: deleteOwn } = useDeleteOwnMessage(relayUrl, groupId);
  const replyContextFor = useNip29CommentContext(root.id, threadRepliesFor, relayUrl);

  const transport = useMemo<ChatTransport>(
    () => ({
      messages: [],
      isLoading: false,
      canWrite,
      canModerate: false,
      threadRepliesFor,
      reactionsFor,
      sendThreadReply: async (r, content, tags, parent) => {
        await sendThreadReply(r, content, tags, parent);
        onReplied?.();
      },
      ...(onDeleted ? {
        deleteMessage: (event: ChatMsg) => void deleteOwn({ event }).then(() => onDeleted(event), () => undefined),
      } : {}),
    }),
    [canWrite, threadRepliesFor, reactionsFor, sendThreadReply, deleteOwn, onReplied, onDeleted],
  );

  return (
    <ChatScopeContext.Provider value={chatScope}>
      <ThreadPanel
        root={root}
        rootTitle={nip29ThreadTitle(root)}
        rootUneditable={root.kind === KIND_THREAD}
        nestedReplies={root.kind === KIND_THREAD}
        replyContextFor={replyContextFor}
        transport={transport}
        relayUrl={relayUrl}
        groupId={groupId}
        canWrite={canWrite}
        onClose={onClose}
      />
    </ChatScopeContext.Provider>
  );
}
