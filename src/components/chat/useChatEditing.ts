import { useCallback, useRef, useState } from "react";

import { lastEditableOwnMessage, type ChatMsg } from "@/components/chat/transport";
import { toast } from "@/hooks/useToast";
import { t } from "@/i18n";
import { attachmentEditTags } from "@/lib/editedAttachments";
import { extractTextSpans, readTextSpans, sameTextSpans, textSpanTags, trimTextSpans } from "@/lib/textSpans/spans";

/**
 * Inline message editing shared by every chat surface, including `editLast`
 * (↑-to-edit). Inputs are read through a ref so callbacks stay render-stable.
 * No reset here: each caller decides via `setEditingId` (DMs clear on switch,
 * Concord doesn't).
 */
export function useChatEditing(input: {
  /** `tags`: the edited text's emoji tags from the edit box and its attachment set when that changed, then its colour and time spans. */
  edit: (original: ChatMsg, content: string, tags: string[][]) => Promise<unknown> | void;
  messages: readonly ChatMsg[];
  /** Whether an id is a still-pending/failed optimistic send (not editable). */
  isPending?: (id: string) => boolean;
  self: string | undefined;
  /** Colour markup and `<t:…>` codes leave the edited text and ride as tags (Concord, NIP-17). */
  textEffects?: boolean;
}) {
  const latest = useRef(input);
  latest.current = input;
  const [editingId, setEditingId] = useState<string | undefined>(undefined);

  const startEditing = useCallback((event: ChatMsg) => setEditingId(event.id), []);
  const cancelEditing = useCallback(() => setEditingId(undefined), []);

  const handleEditSubmit = useCallback(async (original: ChatMsg, content: string, emoji: string[][] = []) => {
    setEditingId(undefined);
    let trimmed = content.trim();
    let tags = emoji;
    // A changed attachment set is an edit even when the text is unchanged.
    const attachmentsChanged = attachmentEditTags(emoji).length > 0;
    if (latest.current.textEffects) {
      const { plain, spans } = trimTextSpans(extractTextSpans(trimmed));
      // Only the colour changed is still an edit.
      if (!attachmentsChanged && plain === original.content.trim() && sameTextSpans(spans, readTextSpans(original.tags, original.content))) return;
      trimmed = plain;
      tags = [...emoji, ...textSpanTags(spans)];
    } else if (!attachmentsChanged && trimmed === original.content.trim()) return;
    if (!trimmed) return;
    try {
      await latest.current.edit(original, trimmed, tags);
    } catch {
      toast({
        title: t({ id: "useChatEditing.failedTitle", defaultMessage: "Edit failed" }),
        description: t({ id: "useChatEditing.failedDescription", defaultMessage: "Could not publish the edit." }),
        variant: "destructive",
      });
    }
  }, []);

  const editLast = useCallback(() => {
    const { messages, self, isPending } = latest.current;
    const target = lastEditableOwnMessage(messages, self, isPending);
    if (!target) return false;
    setEditingId(target.id);
    return true;
  }, []);

  return { editingId, setEditingId, startEditing, cancelEditing, handleEditSubmit, editLast };
}
