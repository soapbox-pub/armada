import { ChevronDown, Eye, Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { CodeBlock } from "@/components/chat/Markdown";
import { useRoutedCandidates } from "@/hooks/useBlossomCandidates";
import { FormattedMessage } from "@/i18n";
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
  /** The message's media is held: fetch only on a tap. */
  held?: boolean;
  downloadRow: ReactNode;
  className?: string;
}

/**
 * A text file's contents under its download row, as a code block. The bytes are
 * decoded as UTF-8 and shown as text only; a file that isn't text, is too large
 * or fails to load stays a plain download row.
 */
export function TextAttachment({ url, lang, encryption, fallbacks, size, held, downloadRow, className }: Props) {
  const { sources } = useRoutedCandidates(url, fallbacks);
  const [allowed, setAllowed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState<{ sources: string[]; text: string | null }>();
  const tooLarge = size !== undefined && size > MAX_TEXT_PREVIEW_BYTES;
  const shouldLoad = !tooLarge && (!held || allowed);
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

  let body: ReactNode;
  if (!shouldLoad) {
    body = (
      <button type="button" className={toggleClass} onClick={() => setAllowed(true)}>
        <Eye className="size-3.5" aria-hidden />
        <FormattedMessage id="textAttachment.showPreview" defaultMessage="Show preview" />
      </button>
    );
  } else if (text === undefined) {
    body = (
      <div className="flex min-h-16 items-center justify-center clip-corner-lg bg-muted/50">
        <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
      </div>
    );
  } else {
    const { head, truncated } = textPreviewHead(text, COLLAPSED_LINES);
    const open = expanded && truncated;
    body = (
      <>
        <CodeBlock
          code={open ? text : head}
          copyValue={text}
          lang={lang || undefined}
          className="my-0"
          preClassName={open ? "max-h-[32rem] overflow-y-auto" : undefined}
        />
        {truncated && (
          <button type="button" className={toggleClass} aria-expanded={open} onClick={() => setExpanded(!open)}>
            <ChevronDown className={cn("size-3.5", open && "rotate-180")} aria-hidden />
            {open ? (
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
      {downloadRow}
      {body}
    </div>
  );
}
