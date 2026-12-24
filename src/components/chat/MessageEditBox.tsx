import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { EditAttachments, type ReplacedImage } from "@/components/chat/EditAttachments";
import { MentionAutocomplete } from "@/components/chat/MentionAutocomplete";
import { MentionRosterContext } from "@/components/chat/mentionRoster";
import { RichTextarea } from "@/components/chat/RichTextarea";
import { TextareaResizeHandle } from "@/components/chat/TextareaResizeHandle";
import { useRichText } from "@/components/chat/useRichText";
import { useAutosizeTextarea } from "@/hooks/useAutosizeTextarea";
import { useChatScope } from "@/hooks/useChatScope";
import { useCustomEmojis } from "@/hooks/useCustomEmojis";
import { FormattedMessage, common } from "@/i18n";
import { collectEmojiTags, emojisCarriedBy } from "@/lib/customEmoji";
import { attachmentImetas } from "@/lib/editedAttachments";
import { parseImetaMap } from "@/lib/imeta";
import { mimeFromExt } from "@/lib/mediaUrls";
import { readTextSpans, restoreTextSpans } from "@/lib/textSpans/spans";
import { isTextSpanTag } from "@/lib/textSpans/tags";

/** The tallest a drag may make the field. */
const maxChosenHeight = () => Math.max(160, Math.round(window.innerHeight * 0.7));

interface MessageEditBoxProps {
  /** The message's canonical content. */
  content: string;
  /** The message's tags: its own NIP-30 emoji draw as images too. */
  tags: string[][];
  sendOnEnter: boolean;
  /**
   * `emoji`: the NIP-30 tags, and a community emoji's `imeta`, for the text's emoji; then,
   * when an image was replaced, every attachment's `imeta` (the edit names the whole set).
   */
  onSubmit: (text: string, emoji: string[][]) => void;
  onCancel: () => void;
}

/** In-place edit of a sent message: the composer's mention rendering and autocomplete, and its markdown. */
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
  const rich = useRichText({ value: text, onValueChange: setText, textareaRef, emojiUrl });
  const scope = useChatScope();
  // As the surfaces that send it: a Concord channel or a NIP-17 conversation, or text already coloured.
  const textEffects = scope?.kind === "concord" || scope?.kind === "dm" || spanKey !== "[]";
  // The message's own emoji win over the palette's, as they do on screen; a community
  // emoji's keys ride only inside its Community's encryption (CORD-04 §11).
  // Images can be replaced where the edit carries their `imeta`: Concord's fold and a NIP-17 replacement.
  const replaceable = scope?.kind === "concord" || scope?.kind === "dm";
  const images = useMemo(
    () =>
      replaceable
        ? [...parseImetaMap(attachmentImetas(tags)).values()].filter((entry) =>
          (entry.mime || mimeFromExt(entry.url.split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "")).startsWith("image/"))
        : [],
    [replaceable, tags],
  );
  const [replaced, setReplaced] = useState<ReadonlyMap<string, ReplacedImage>>(() => new Map());
  const [uploading, setUploading] = useState(false);
  // The text names an attachment by its URL where it shows one; the new image takes its place.
  const replacedRef = useRef(replaced);
  replacedRef.current = replaced;
  const onReplace = useCallback((originalUrl: string, image: ReplacedImage) => {
    const shown = replacedRef.current.get(originalUrl)?.url ?? originalUrl;
    setText((current) => current.split(shown).join(image.url));
    setReplaced((prev) => new Map(prev).set(originalUrl, image));
  }, []);
  const expiresAt = useMemo(() => {
    const value = Number(tags.find(([name]) => name === "expiration")?.[1]);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }, [tags]);

  const submit = () => {
    if (uploading) return;
    const emojiTags = collectEmojiTags(text, [...emojis, ...emojisCarriedBy(tags)], { sealed: scope?.kind === "concord" });
    const attachments = replaced.size === 0
      ? []
      : attachmentImetas(tags).map((tag) => {
        const url = tag.find((field) => field.startsWith("url "))?.slice(4);
        return (url && replaced.get(url)?.imeta) || tag;
      });
    onSubmit(text, [...emojiTags, ...attachments]);
  };
  const { replaceRange } = rich.handle;
  const insertMention = useCallback(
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
            // The mention menu claims Enter/Tab/Escape while open; Enter may also be confirming an IME composition.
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
          onInsertMention={insertMention}
          restrictToPubkeys={mentionRoster}
        />
      )}
      {images.length > 0 && (
        <EditAttachments
          images={images}
          encrypt
          expiresAt={expiresAt}
          replaced={replaced}
          onReplace={onReplace}
          onBusyChange={setUploading}
        />
      )}
      <div className="flex items-center gap-2 touch:gap-4 mt-1 text-2xs text-muted-foreground">
        <button
          type="button"
          className="font-semibold text-primary hover:underline disabled:opacity-50 disabled:no-underline touch:py-2"
          disabled={uploading}
          onClick={submit}
        >
          <FormattedMessage {...common.save} />
        </button>
        <button type="button" className="hover:text-foreground touch:py-2" onClick={onCancel}>
          <FormattedMessage {...common.cancel} />
        </button>
        <span className="opacity-70 touch:hidden">
          {sendOnEnter
            ? <FormattedMessage id="messageEditBox.hint" defaultMessage="escape to cancel · enter to save" />
            : <FormattedMessage id="messageEditBox.hintModifier" defaultMessage="escape to cancel · ctrl+enter to save" />}
        </span>
      </div>
    </div>
  );
}
