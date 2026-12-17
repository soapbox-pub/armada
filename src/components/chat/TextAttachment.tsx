import { ChevronDown, Loader2 } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { CodeBlock } from "@/components/chat/Markdown";
import { useRoutedCandidates } from "@/hooks/useBlossomCandidates";
import { FormattedMessage, useIntl } from "@/i18n";
import { decryptBuffer, fetchCapped, verifyPlaintextHash } from "@/lib/encryptedMedia";
import { decodeTextPreview, MAX_TEXT_PREVIEW_BYTES, textPreviewHead } from "@/lib/textAttachment";
import { cn } from "@/lib/utils";

import type { ImetaEncryption } from "@/lib/imeta";

/** Lines shown before "Show more". */
const COLLAPSED_LINES = 12;

const toggleClass = "flex min-h-8 touch:min-h-11 w-full items-center justify-center gap-1.5 clip-corner-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-background/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

interface Props {
  url: string;
  /** Code-block language (`""` = plain). */
  lang: string;
  encryption?: ImetaEncryption;
  fallbacks?: string[];
  /** Sender-declared; a file declared too large isn't fetched for a preview. */
  size?: number;
  downloadRow: ReactNode;
  className?: string;
}

/**
 * A text file's contents under its download row, as a code block, collapsed
 * until the chevron opens it; nothing is fetched before that, held media or not.
 * The bytes are decoded as UTF-8 and shown as text only; a file that isn't text,
 * is too large or fails to load stays a plain download row.
 */
export function TextAttachment({ url, lang, encryption, fallbacks, size, downloadRow, className }: Props) {
  const intl = useIntl();
  const panelId = useId();
  const { sources } = useRoutedCandidates(url, fallbacks);
  const [open, setOpen] = useState(false);
  // Once fetched, the text is kept through a collapse.
  const [opened, setOpened] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState<{ sources: string[]; text: string | null }>();
  const tooLarge = size !== undefined && size > MAX_TEXT_PREVIEW_BYTES;
  const shouldLoad = !tooLarge && opened;
  const text = shouldLoad && loaded?.sources === sources ? loaded.text : undefined;

  useEffect(() => {
    if (!shouldLoad || !sources.length) return;
    const controller = new AbortController();
    void (async () => {
      let value: string | null = null;
      try {
        const raw = await fetchCapped(sources, { maxBytes: MAX_TEXT_PREVIEW_BYTES, signal: controller.signal });
        const bytes = new Uint8Array(encryption ? await decryptBuffer(raw, encryption.key, encryption.nonce) : raw);
        await verifyPlaintextHash(bytes, encryption?.ox);
        value = decodeTextPreview(bytes);
      } catch { /* Not previewable: the download row stands alone. */ }
      if (!controller.signal.aborted) setLoaded({ sources, text: value });
    })();
    return () => controller.abort();
  }, [shouldLoad, sources, encryption]);

  if (tooLarge || !sources.length || text === null || text === "") return downloadRow;

  let body: ReactNode = null;
  if (!open) {
    // Collapsed: the panel stays empty.
  } else if (text === undefined) {
    body = (
      <div className="flex min-h-16 items-center justify-center clip-corner-lg bg-muted/50">
        <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
      </div>
    );
  } else {
    const { head, truncated } = textPreviewHead(text, COLLAPSED_LINES);
    const all = expanded && truncated;
    body = (
      <>
        <CodeBlock
          code={all ? text : head}
          copyValue={text}
          lang={lang || undefined}
          className="my-0"
          preClassName={all ? "max-h-[32rem] overflow-y-auto" : undefined}
        />
        {truncated && (
          <button type="button" className={toggleClass} aria-expanded={all} onClick={() => setExpanded(!all)}>
            <ChevronDown className={cn("size-3.5", all && "rotate-180")} aria-hidden />
            {all ? (
              <FormattedMessage id="textAttachment.showLess" defaultMessage="Show less" />
            ) : (
              <FormattedMessage
                id="textAttachment.showAll"
                defaultMessage="Show all {count, plural, one {# line} other {# lines}}"
                values={{ count: text.split("\n").length }}
              />
            )}
          </button>
        )}
      </>
    );
  }

  return (
    <div className={cn("my-1.5 w-full max-w-xl space-y-1", className)} onClick={(e) => e.stopPropagation()}>
      <div className="relative [&>button:first-child]:pr-12">
        {downloadRow}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={open
            ? intl.formatMessage({ id: "textAttachment.hidePreview", defaultMessage: "Hide preview" })
            : intl.formatMessage({ id: "textAttachment.showPreview", defaultMessage: "Show preview" })}
          onClick={() => {
            setOpened(true);
            setOpen(!open);
          }}
          className="absolute inset-y-1 right-1 flex w-10 touch:w-11 items-center justify-center clip-corner-lg text-muted-foreground hover:bg-background/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      <div id={panelId} hidden={!open} className="space-y-1">
        {body}
      </div>
    </div>
  );
}
