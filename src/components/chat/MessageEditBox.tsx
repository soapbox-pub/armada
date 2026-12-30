import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { EditAttachments, type EditedImage } from "@/components/chat/EditAttachments";
import { EmojiShortcodeAutocomplete } from "@/components/chat/EmojiShortcodeAutocomplete";
import { MentionAutocomplete } from "@/components/chat/MentionAutocomplete";
import { MentionRosterContext } from "@/components/chat/mentionRoster";
import { RichTextarea } from "@/components/chat/RichTextarea";
import { TextareaResizeHandle } from "@/components/chat/TextareaResizeHandle";
import { useRichText } from "@/components/chat/useRichText";
import { useAutosizeTextarea } from "@/hooks/useAutosizeTextarea";
import { useChatScope } from "@/hooks/useChatScope";
import { useCustomEmojis } from "@/hooks/useCustomEmojis";
import { useStableCallback } from "@/hooks/useStableCallback";
import { FormattedMessage, common } from "@/i18n";
import { collectEmojiTags, emojisCarriedBy } from "@/lib/customEmoji";
import { completedShortcodeAt } from "@/lib/emojiShortcode";
import { attachmentImetas, attachmentSetTags } from "@/lib/editedAttachments";
import { parseImetaMap } from "@/lib/imeta";
import { mimeFromExt } from "@/lib/mediaUrls";
import { extractTextSpans, readTextSpans, restoreTextSpans } from "@/lib/textSpans/spans";
import { isTextSpanTag } from "@/lib/textSpans/tags";

/** The tallest a drag may make the field. */
const maxChosenHeight = () => Math.max(160, Math.round(window.innerHeight * 0.7));

interface EditedAttachment {
  url: string;
  imeta: string[];
  /** Uploaded in this edit. */
  uploaded?: boolean;
  /** Uploaded beside the message's own, so the text doesn't name it yet. */
  added?: boolean;
}

/** `text` without an attachment's URL, and without the line it had to itself. */
function withoutUrl(text: string, url: string): string {
  return text
    .split("\n")
    .filter((line) => line.trim() !== url)
    .map((line) => line.split(url).join(""))
    .join("\n");
}

function isImage(imeta: string[]): boolean {
  const [entry] = parseImetaMap([imeta]).values();
  if (!entry) return false;
  return (entry.mime || mimeFromExt(entry.url.split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "")).startsWith("image/");
}

interface MessageEditBoxProps {
  /** The message's canonical content. */
  content: string;
  /** The message's tags: its own NIP-30 emoji draw as images too. */
  tags: string[][];
  sendOnEnter: boolean;
  /**
   * `emoji`: the NIP-30 tags, and a community emoji's `imeta`, for the text's emoji; then,
   * when an image was added, replaced or removed, the whole attachment set (`attachmentSetTags`).
   */
  onSubmit: (text: string, emoji: string[][]) => void;
  onCancel: () => void;
}

/** In-place edit of a sent message: the composer's mention and emoji rendering and autocomplete, and its markdown. */
export function MessageEditBox({ content, tags, sendOnEnter, onSubmit, onCancel }: MessageEditBoxProps) {
  // Coloured runs and shared times come back as the markup they were written with.
  const spanKey = JSON.stringify(tags.filter(isTextSpanTag));
  const initial = useMemo(
    () => (spanKey === "[]" ? content : restoreTextSpans(content, readTextSpans(JSON.parse(spanKey) as string[][], content))),
    [content, spanKey],
  );
  const [text, setText] = useState(initial);
  useEffect(() => setText(initial), [initial]);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { emojis } = useCustomEmojis();
  const emojiUrl = useMemo(() => {
    const urls = new Map(emojis.map((e) => [e.shortcode, e.url]));
    for (const [name, code, url] of tags) if (name === "emoji" && code && url) urls.set(code, url);
    return (shortcode: string) => urls.get(shortcode);
  }, [emojis, tags]);
  // As the composer: a single `:` typed at the caret closes a shortcode, unless it names a custom emoji.
  const customShortcodes = useMemo(() => new Set(emojis.map((e) => e.shortcode)), [emojis]);
  const completeShortcode = useStableCallback(
    (display: string, caret: number, prev: string) =>
      display.length === prev.length + 1 && display[caret - 1] === ":"
        ? completedShortcodeAt(display, caret, customShortcodes)
        : null,
  );
  const rich = useRichText({ value: text, onValueChange: setText, textareaRef, emojiUrl, completeEdit: completeShortcode });
  const scope = useChatScope();
  // As the surfaces that send it: a Concord channel or a NIP-17 conversation, or text already coloured.
  const textEffects = scope?.kind === "concord" || scope?.kind === "dm" || spanKey !== "[]";
  // Images can be changed where the edit carries their `imeta`: Concord's fold and a NIP-17 replacement.
  const canEditImages = scope?.kind === "concord" || scope?.kind === "dm";
  const original = useMemo(
    () => [...parseImetaMap(attachmentImetas(tags)).keys()].map((url): EditedAttachment => ({
      url,
      imeta: tags.findLast((tag) => tag[0] === "imeta" && tag.includes(`url ${url}`)) ?? ["imeta", `url ${url}`],
    })),
    [tags],
  );
  const [edited, setEdited] = useState<EditedAttachment[] | undefined>(undefined);
  const attachments = edited ?? original;
  const attachmentsChanged = edited !== undefined && edited.map((a) => a.url).join("\n") !== original.map((a) => a.url).join("\n");
  const images = useMemo(
    () => attachments
      // One uploaded here may have become a file (a RAW photo), and still needs its buttons.
      .filter((a) => a.uploaded || isImage(a.imeta))
      .flatMap((a) => [...parseImetaMap([a.imeta]).values()]),
    [attachments],
  );
  const [uploading, setUploading] = useState(false);
  const onAdd = useStableCallback((image: EditedImage) => {
    setEdited((prev = original) => [...prev.filter((a) => a.url !== image.url), { ...image, uploaded: true, added: true }]);
  });
  // The text names an attachment by its URL where it shows one; the new image takes its place.
  const onReplace = useStableCallback((url: string, image: EditedImage) => {
    setText((current) => current.split(url).join(image.url));
    setEdited((prev = original) => prev.map((a) => (a.url === url ? { ...image, uploaded: true, added: a.added } : a)));
  });
  const onRemove = useStableCallback((url: string) => {
    setText((current) => withoutUrl(current, url));
    setEdited((prev = original) => prev.filter((a) => a.url !== url));
  });
  const expiresAt = useMemo(() => {
    const value = Number(tags.find(([name]) => name === "expiration")?.[1]);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }, [tags]);

  // With its last image gone and no text, nothing is left to save.
  const emptied = attachmentsChanged && attachments.length === 0 && !text.trim();

  const submit = () => {
    if (uploading || emptied) return;
    // The message's own emoji win over the palette's, as they do on screen; a community
    // emoji's keys ride only inside its Community's encryption (CORD-04 §11).
    const emojiTags = collectEmojiTags(text, [...emojis, ...emojisCarriedBy(tags)], { sealed: scope?.kind === "concord" });
    let body = text;
    if (canEditImages && !text.trim()) {
      body = attachments.map((a) => a.url).join("\n");
    } else if (!textEffects || extractTextSpans(text).spans.length === 0) {
      // As the composer sends them: after the text, but only in `imeta` beside coloured text.
      const added = attachments.filter((a) => a.added && !text.includes(a.url)).map((a) => a.url);
      if (added.length > 0) body = [text.trimEnd(), ...added].join("\n");
    }
    onSubmit(body, [...emojiTags, ...(attachmentsChanged ? attachmentSetTags(attachments.map((a) => a.imeta)) : [])]);
  };
  const { replaceRange } = rich.handle;
  const insertAtCursor = useCallback(
    ({ start, end, replacement }: { start: number; end: number; replacement: string }) => replaceRange(start, end, replacement),
    [replaceRange],
  );
  // An edit carries its text and emoji, nothing that notifies: profiles, but no @everyone or roles.
  const mentionRoster = useContext(MentionRosterContext);
  const [chosenHeight, setChosenHeight] = useState<number | null>(null);
  const autosizeRef = useAutosizeTextarea(rich.display, 160, chosenHeight ?? 0);
  // Place the caret at the end when an edit opens (autoFocus puts it at the start).
  const caretPlacedRef = useRef(false);
  const setRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      autosizeRef(el);
      if (!el) {
        caretPlacedRef.current = false;
        return;
      }
      if (caretPlacedRef.current) return;
      caretPlacedRef.current = true;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    },
    [autosizeRef],
  );

  return (
    <div className="relative mt-0.5">
      <div className="relative">
        <RichTextarea
          rich={rich}
          ref={setRef}
          textEffects={textEffects}
          onKeyDown={(e) => {
            // An open mention or emoji menu claims Enter/Tab/Escape; Enter may also be confirming an IME composition.
            if (e.defaultPrevented || e.nativeEvent.isComposing) return;
            const saveKey = sendOnEnter
              ? e.key === "Enter" && !e.shiftKey
              : e.key === "Enter" && (e.ctrlKey || e.metaKey);
            if (saveKey) {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
          rows={1}
          style={chosenHeight === null ? undefined : { maxHeight: "none" }}
          className="block w-full resize-none rounded-md bg-background border border-input px-2 py-1.5 text-chat max-h-40 overflow-y-auto focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        <TextareaResizeHandle
          edge="bottom"
          targetRef={textareaRef}
          maxHeight={maxChosenHeight}
          onResize={setChosenHeight}
          className="-bottom-1.5"
        />
      </div>
      {mentionRoster && (
        <MentionAutocomplete
          textareaRef={textareaRef}
          content={rich.display}
          isMentionStart={rich.handle.isMentionStart}
          onInsertMention={insertAtCursor}
          restrictToPubkeys={mentionRoster}
        />
      )}
      <EmojiShortcodeAutocomplete textareaRef={textareaRef} content={rich.display} onInsertEmoji={insertAtCursor} />
      {canEditImages && (
        <EditAttachments
          images={images}
          encrypt
          expiresAt={expiresAt}
          onAdd={onAdd}
          onReplace={onReplace}
          onRemove={onRemove}
          onBusyChange={setUploading}
        />
      )}
      <div className="flex items-center gap-2 touch:gap-4 mt-1 text-2xs text-muted-foreground">
        <button
          type="button"
          className="font-semibold text-primary hover:underline disabled:opacity-50 disabled:no-underline touch:py-2"
          disabled={uploading || emptied}
          onClick={submit}
        >
          <FormattedMessage {...common.save} />
        </button>
        <button type="button" className="hover:text-foreground touch:py-2" onClick={onCancel}>
          <FormattedMessage {...common.cancel} />
        </button>
        {emptied ? (
          <span role="status">
            <FormattedMessage id="messageEditBox.empty" defaultMessage="Nothing is left to save. Delete the message instead." />
          </span>
        ) : (
          <span className="opacity-70 touch:hidden">
            {sendOnEnter
              ? <FormattedMessage id="messageEditBox.hint" defaultMessage="escape to cancel · enter to save" />
              : <FormattedMessage id="messageEditBox.hintModifier" defaultMessage="escape to cancel · ctrl+enter to save" />}
          </span>
        )}
      </div>
    </div>
  );
}
