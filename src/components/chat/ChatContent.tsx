import { ChevronsDown, Copy, Download, Expand, Share2 } from "lucide-react";
import { nip19 } from "nostr-tools";
import { Fragment, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { BlurhashCanvas } from "@/components/BlurhashCanvas";
import { AudioMessage } from "@/components/chat/AudioMessage";
import { CashuToken } from "@/components/chat/CashuToken";
import { CharacterCardEmbed } from "@/components/chat/CharacterCard";
import { ContentBoundary } from "@/components/chat/ContentBoundary";
import { rememberImageDim, seenImageDim } from "@/components/chat/imageDims";
import { emojify } from "@/components/chat/emojify";
import { EmbeddedNaddr, EmbeddedNote } from "@/components/chat/EmbeddedNote";
import { FileAttachment } from "@/components/chat/FileAttachment";
import { MagnetAttachment } from "@/components/chat/TorrentAttachment";
import { HeldMedia, HeldPreviews } from "@/components/chat/HeldMedia";
import { hideMessageMedia, revealMessageMedia, useAuthorBlocked, useMediaHeld, useMediaUrlHold, useMessageRevealed } from "@/components/chat/mediaHold";
import { mediaHost } from "@/lib/mediaPolicy";
import { BuzzInviteEmbed } from "@/components/chat/BuzzInviteEmbed";
import { Nip29GroupInviteEmbed } from "@/components/chat/Nip29GroupInviteEmbed";
import { InviteEmbed } from "@/components/chat/InviteEmbed";
import { GiftEmbed } from "@/components/chat/GiftEmbed";
import { Lightbox } from "@/components/chat/Lightbox";
import { LinkEmbed } from "@/components/chat/LinkEmbed";
import { MediaFallback } from "@/components/chat/MediaFallback";
import { MediaSpoilerCover, SPOILER_MEDIA_CLASS } from "@/components/chat/MediaSpoiler";
import { CodeBlock, InlineCode } from "@/components/chat/Markdown";
import { ChatRouteEmbed } from "@/components/chat/ChatRouteEmbed";
import { ProfilePreviewCard } from "@/components/chat/ProfilePreviewCard";
import { renderInlineNodes } from "@/components/chat/markdownRender";
import { Spoiler } from "@/components/chat/Spoiler";
import { SpanPainter } from "@/components/chat/TextSpans";
import { markTextSpans, stripSentinels } from "@/lib/textSpans/paint";
import { hasSpanTags, readTextSpans } from "@/lib/textSpans/spans";
import { VideoPlayer } from "@/components/chat/VideoPlayer";
import { XdcAttachment } from "@/components/chat/XdcAttachment";
import { DisplayName } from "@/components/DisplayName";
import { defaultConfig } from "@/contexts/AppContext";
import { useAuthor } from "@/hooks/useAuthor";
import { useChannelNav } from "@/hooks/useChannelNav";
import { type MentionNameMap, useMentionNameMap } from "@/hooks/useMentionNameMap";
import { useCustomEmojis } from "@/hooks/useCustomEmojis";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { CASHU_TOKEN_PATTERN, parseCashuToken } from "@/lib/cashu";
import { isCharacterCardCandidate, sniffCharacterCard } from "@/lib/characterCard";
import { emojiImetaUrls, readRumorEmoji, type SealedEmoji } from "@/concord/lib/emojiSet";
import { PublicNoteContext } from "@/components/chat/publicNote";
import { ChatScopeContext } from "@/contexts/ChatScopeContext";
import { canCopyImages, writeClipboardImage, writeClipboardText } from "@/lib/clipboard";
import { dittoHashtagUrl, dittoNip19Url } from "@/lib/dittoUrl";
import { getDisplayName } from "@/lib/getDisplayName";
import { HASHTAG_PATTERN } from "@/lib/hashtag";
import { isBuzzInviteUrl } from "@/buzz/invite";
import { isInviteUrl } from "@/concord/lib/invite";
import { parseGiftUrl } from "@/lib/ultraGift";
import { EVERYONE_MENTION_PATTERN } from "@/concord/lib/everyoneMention";
import { parseFileMessageTags, parseImetaMap } from "@/lib/imeta";
import { KIND_DM_FILE } from "@/lib/nip17/protocol";
import { cutSpoilers, isIcannHost, maybeInSpoiler, orderedListIndent, parseInline, parseInlineRun, splitInlineCode, splitMarkdownBlocks, splitMarkdownLinks } from "@/lib/markdown";
import { filenameFromUrl } from "@/lib/fileBytes";
import { AUDIO_EXTS, EMBED_MEDIA_URL_REGEX, IMAGE_URL_REGEX, isGifLikeUrl, isTorrentAttachment, isUnplayableVideo, mimeFromExt } from "@/lib/mediaUrls";
import { LINK_TOKEN_PATTERN, linkAddress, trackStyles, withoutTrailingPunctuation } from "@/lib/linkPattern";
import { KIND_GROUP_METADATA, nip29GroupPath, parseGroupAddress, type GroupAddress } from "@/lib/nip29";
import { normalizeRelayUrl, relayToRouteParam } from "@/lib/platform";
import { displayHost, isMagnetUri, sanitizeUrl } from "@/lib/sanitizeUrl";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { isNsiteUrl } from "@/lib/nsiteUrl";
import { isPaymentUri } from "@/lib/paymentTargets";
import { parseSelfLink } from "@/lib/selfLink";
import { stripTrackingParams } from "@/lib/trackingParams";
import { WEBXDC_MIME, isWebxdcMime } from "@/lib/webxdcMime";
import { cn } from "@/lib/utils";
import { downloadUrl, savedDescription } from "@/lib/downloadFile";
import { canShareFiles, shareFile } from "@/lib/share";
import { bolt11AmountSats, formatSats } from "@/lib/zaps";
import { useLongPress } from "@/hooks/useLongPress";
import { useMediaWithFallback } from "@/hooks/useMediaWithFallback";
import { useRoutedCandidates } from "@/hooks/useBlossomCandidates";
import { isBuzzMediaUrl } from "@/buzz/media";
import { decryptAttachmentToObjectURL, peekPrimedAttachment } from "@/lib/encryptedMedia";
import { captureLoadedMedia } from "@/lib/mediaCache";
import { toast, useToast } from "@/hooks/useToast";
import { common, defineMessage, FormattedMessage, t, useIntl } from "@/i18n";
import { useWallet } from "@/hooks/useWallet";
import { useChatImageMenu } from "@/contexts/ChatImageMenuContext";

import type { AddrCoords } from "@/hooks/useEvent";
import type { CharaCard } from "@/lib/characterCard";
import type { ChatRoute } from "@/lib/routes";
import type { MessageActionItem } from "@/components/chat/messageActions";
import type { ImetaEncryption, ImetaEntry } from "@/lib/imeta";
import type { MdAlign, MdBlock, MdList } from "@/lib/markdown";
import { cacheTokens, TOKEN_CACHE } from "@/components/chat/tokenCache";
import type { EncryptedRef } from "@/hooks/useResolvedMediaSrc";
import type { Key, ReactNode } from "react";
import type { NostrRumor } from "@/lib/nostrRumor";
import { findPrivateItem, parsePrivateItems } from "@/lib/privateItem";
import { CUSTOM_EMOJI_PATTERN, CUSTOM_EMOJI_REGEX } from "@/lib/shortcodePattern";
import { MotionImg } from "@/components/ui/MotionImg";
import { useAppConfigField } from "@/hooks/useAppConfigField";

interface ChatContentProps {
  event: NostrRumor;
  className?: string;
  /** Render nested nostr embeds as links, not cards (prevents recursion in embedded cards). */
  disableNoteEmbeds?: boolean;
  highlight?: string;
  /** Rendered instead of `event.content` (e.g. a /me body); tags still come from `event`. */
  contentOverride?: string;
  /** Mention chips without the `@` (for /me prose). */
  noMentionAtPrefix?: boolean;
  /** Clamp text-only content to this many lines; ignored with block media. */
  clampLines?: number;
  /** Also render headings 4–6 and `[text](url)` links (git issues/PRs/comments). */
  documentMarkdown?: boolean;
  /** Render authorized literal `@everyone` occurrences as mass-mention chips. */
  everyoneMention?: boolean;
}

const BECH32_CHARS = "023456789acdefghjklmnpqrstuvwxyz";

/**
 * A NIP-19 event/naddr as the TERMINAL path segment of a URL (njump-style).
 * `npub`/`nprofile` are excluded: a mention chip would discard the sender's
 * link. Terminal-only so mid-path ids (gitworkshop.dev/npub1…/…/nevent1…)
 * don't claim the whole link. Captured in group 1.
 */
const NOSTR_IN_URL_REGEX = new RegExp(
  `\\/((?:nevent1|naddr1|note1)[${BECH32_CHARS}]{10,})\\/?(?:[?#]|$)`,
  "i",
);

type NostrInUrl =
  | { kind: "event"; eventId: string; relays?: string[]; author?: string }
  | { kind: "addr"; addr: AddrCoords; relays?: string[] };

function splitAddr({ kind, pubkey, identifier, relays }: nip19.AddressPointer): { addr: AddrCoords; relays?: string[] } {
  return { addr: { kind, pubkey, identifier }, relays };
}

/** Decode a nostr entity from a URL path; the caller keeps the URL as a source back-link. */
function extractNostrFromUrl(url: string): NostrInUrl | null {
  const match = url.match(NOSTR_IN_URL_REGEX);
  if (!match) return null;
  try {
    const decoded = nip19.decode(match[1]);
    switch (decoded.type) {
      case "naddr":
        return { kind: "addr", ...splitAddr(decoded.data) };
      case "note":
        return { kind: "event", eventId: decoded.data as string };
      case "nevent":
        return {
          kind: "event",
          eventId: decoded.data.id,
          relays: decoded.data.relays,
          author: decoded.data.author,
        };
    }
  } catch {
    // invalid identifier — fall through to a plain link
  }
  return null;
}

/** A NIP-29 group reference as a join card, or an in-app link mid-sentence. */
function groupRouteToken(url: string, group: GroupAddress, card: boolean): ContentToken {
  return card
    ? { type: "group-invite-embed", url, group }
    : { type: "self-link", url, path: nip29GroupPath(group) };
}

/** `thumb`: the sender's smaller preview (imeta `thumb`), shown inline; the lightbox opens `url`. */
type ImageRef = EncryptedRef & { alt?: string; spoiler?: boolean; thumb?: string };

function imageRefOf(t: Extract<ContentToken, { type: "image-embed" }>): ImageRef {
  return { url: t.url, encryption: t.encryption, mime: t.mime, dim: t.dim, blurhash: t.blurhash, fallbacks: t.fallbacks, alt: t.alt, spoiler: t.spoiler, thumb: t.thumb, name: t.name };
}

/** An imeta preview worth loading instead of the image: a distinct, sane URL. */
function previewOf(url: string, thumbnail: string | undefined): string | undefined {
  const thumb = thumbnail ? sanitizeUrl(thumbnail) : undefined;
  return thumb && thumb !== url ? thumb : undefined;
}

export type ContentToken =
  | { type: "text"; value: string }
  | { type: "image-embed"; url: string; encryption?: ImetaEncryption; mime?: string; dim?: string; blurhash?: string; fallbacks?: string[]; alt?: string; spoiler?: boolean; thumb?: string; name?: string }
  | { type: "image-gallery"; urls: ImageRef[] }
  | { type: "media-embed"; url: string; encryption?: ImetaEncryption; mime?: string; fallbacks?: string[] }
  | { type: "file-embed"; url: string; encryption?: ImetaEncryption; mime?: string; name?: string; size?: number; thumbnail?: string; fallbacks?: string[] }
  | { type: "link-embed"; url: string }
  | { type: "invite-embed"; url: string }
  /** An Armada Ultra gift link alone on its line. */
  | { type: "gift-embed"; url: string; from: string }
  | { type: "buzz-invite-embed"; url: string }
  | { type: "group-invite-embed"; url: string; group: GroupAddress }
  | { type: "inline-link"; url: string }
  /** A BitTorrent `magnet:` URI, handed to the OS's torrent client on click. */
  | { type: "magnet-link"; url: string }
  /** A magnet alone on its line — the torrent card. */
  | { type: "magnet-embed"; url: string }
  /** An `nsite://` URL, handed to the OS's nsite handler (Din, Tenna) on click. */
  | { type: "nsite-link"; url: string }
  /** A `bitcoin:` or `lightning:` address, handed to the OS's wallet app on click. */
  | { type: "payment-link"; url: string }
  /** An own-origin chat link alone on its line — the in-app preview card. */
  | { type: "self-chat-embed"; url: string; route: ChatRoute; path: string }
  /** An own-origin chat link mid-sentence — an internal router link. */
  | { type: "self-link"; url: string; path: string }
  | { type: "mention"; pubkey: string }
  | { type: "text-mention"; pubkey: string; raw: string }
  | { type: "everyone-mention"; raw: string }
  | { type: "nevent-embed"; eventId: string; relays?: string[]; author?: string; sourceUrl?: string }
  | { type: "naddr-embed"; addr: AddrCoords; relays?: string[]; url?: string }
  | { type: "nostr-link"; id: string; raw: string }
  | { type: "hashtag"; tag: string; raw: string }
  | { type: "relay-link"; url: string }
  | { type: "lightning-invoice"; invoice: string }
  | { type: "cashu-token"; raw: string }
  | { type: "code-block"; code: string; lang?: string }
  | { type: "inline-code"; code: string }
  | { type: "quote"; tokens: ContentToken[] }
  | { type: "md-link"; text: string; url: string }
  | { type: "heading"; level: number; tokens: ContentToken[] }
  | { type: "subtext"; tokens: ContentToken[] }
  | ListToken
  | { type: "table"; align: MdAlign[]; header: ContentToken[][]; rows: ContentToken[][][] }
  | { type: "rule" }
  | SpoilerToken;

/** A spoiler lifted out of the text by `liftSpoilers`. Those of one `group` are parts of one. */
interface SpoilerToken {
  type: "spoiler";
  tokens: ContentToken[];
  group: number;
}

/** `children[i]`, when present, is the list nested under `items[i]`. */
export interface ListToken {
  type: "list";
  ordered: boolean;
  start: number;
  items: ContentToken[][];
  children?: (ListToken | undefined)[];
}

/** Drop the white space a token's text starts or ends with, in place. */
function trimText(token: ContentToken | undefined, side: "trimStart" | "trimEnd"): void {
  if (token?.type === "text") token.value = token.value[side]();
  else if (token?.type === "spoiler") trimText(token.tokens[side === "trimStart" ? 0 : token.tokens.length - 1], side);
}

function trimEnds(tokens: ContentToken[]): ContentToken[] {
  trimText(tokens[0], "trimStart");
  trimText(tokens[tokens.length - 1], "trimEnd");
  return tokens;
}

/**
 * Collapse whitespace around block tokens, in place. Not `link-embed`: it can
 * render inline, and stripping would glue the URL to adjacent text.
 */
function collapseAroundBlocks(tokens: ContentToken[]): ContentToken[] {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const isBlock = token.type === "image-embed" || token.type === "media-embed"
      || token.type === "file-embed"
      || token.type === "magnet-embed"
      || token.type === "nevent-embed"
      || (token.type === "naddr-embed" && (!token.url || token.addr.kind === 30030))
      || token.type === "lightning-invoice"
      || token.type === "cashu-token"
      || token.type === "code-block" || token.type === "quote"
      || token.type === "invite-embed"
      || token.type === "gift-embed"
      || token.type === "buzz-invite-embed"
      || token.type === "group-invite-embed";
    if (isBlock) trimAround(tokens, i);
  }
  return tokens;
}

function trimAround(tokens: ContentToken[], i: number): void {
  trimText(tokens[i - 1], "trimEnd");
  trimText(tokens[i + 1], "trimStart");
}

/** Tokens inline formatting may span, so `**see https://…**` bolds the link too. */
function isSpannable(token: ContentToken): boolean {
  switch (token.type) {
    case "text":
    case "inline-code":
    case "mention":
    case "text-mention":
    case "everyone-mention":
    case "nostr-link":
    case "hashtag":
    case "relay-link":
    case "inline-link":
    case "magnet-link":
    case "nsite-link":
    case "payment-link":
    case "self-link":
    case "md-link":
      return true;
    case "spoiler":
      return token.tokens.every(isSpannable);
    default:
      return false;
  }
}

/**
 * Split known `@name` aliases (Buzz/legacy mentions, pubkey in a `p` tag) out
 * of plain text. Only aliases in `mentions.byName` match.
 */
function splitTextToken(value: string, mentions: MentionNameMap): ContentToken[] {
  const { regex, byName } = mentions;
  if (!regex || !value) return value ? [{ type: "text", value }] : [];
  const out: ContentToken[] = [];
  let last = 0;
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value)) !== null) {
    const pubkey = byName.get(match[1].toLowerCase());
    // Unreachable (the regex is built from the map); exec advances past it.
    if (!pubkey) continue;
    const at = match.index;
    if (at > last) out.push({ type: "text", value: value.slice(last, at) });
    out.push({ type: "text-mention", pubkey, raw: match[0] });
    last = at + match[0].length;
  }
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function applyTextMentions(tokens: ContentToken[], mentions: MentionNameMap): ContentToken[] {
  return mentions.regex ? splitTexts(tokens, (value) => splitTextToken(value, mentions)) : tokens;
}

/** Split authorized literal `@everyone` tokens out of plain-text leaves. */
function splitEveryoneToken(value: string): ContentToken[] {
  if (!value) return [];
  const regex = new RegExp(EVERYONE_MENTION_PATTERN.source, "gu");
  const out: ContentToken[] = [];
  let last = 0;
  for (const match of value.matchAll(regex)) {
    const prefix = match[1] ?? "";
    const at = (match.index ?? 0) + prefix.length;
    if (at > last) out.push({ type: "text", value: value.slice(last, at) });
    out.push({ type: "everyone-mention", raw: "@everyone" });
    last = at + "@everyone".length;
  }
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

/** A parsed list as tokens, nested lists included. */
function listToken(list: MdList, tokenize: (run: string) => ContentToken[]): ListToken {
  return {
    type: "list",
    ordered: list.ordered,
    start: list.start,
    items: list.items.map(tokenize),
    children: list.children?.map((child) => child && listToken(child, tokenize)),
  };
}

/** A list with `f` applied to every item, nested ones included, in the order they are shown. */
function mapList(list: ListToken, f: (tokens: ContentToken[]) => ContentToken[]): ListToken {
  const items: ContentToken[][] = [];
  const children: ListToken["children"] = [];
  list.items.forEach((item, i) => {
    items.push(f(item));
    const child = list.children?.[i];
    children.push(child && mapList(child, f));
  });
  return { ...list, items, children: list.children && children };
}

/** A token with `f` applied to every run of tokens in it, in the order they are shown. */
function mapNested(token: ContentToken, f: (tokens: ContentToken[]) => ContentToken[]): ContentToken {
  switch (token.type) {
    case "quote":
    case "heading":
    case "subtext":
    case "spoiler":
      return { ...token, tokens: f(token.tokens) };
    case "list":
      return mapList(token, f);
    case "table":
      return { ...token, header: token.header.map((cell) => f(cell)), rows: token.rows.map((row) => row.map((cell) => f(cell))) };
    default:
      return token;
  }
}

/** `tokens` with every text in them, however deep, split into tokens by `split`. */
function splitTexts(tokens: ContentToken[], split: (value: string) => ContentToken[]): ContentToken[] {
  return tokens.flatMap((token) => (token.type === "text" ? split(token.value) : [mapNested(token, (inner) => splitTexts(inner, split))]));
}

function applyEveryoneMentions(tokens: ContentToken[]): ContentToken[] {
  return splitTexts(tokens, splitEveryoneToken);
}

/** The blocks a message's lines are read into. A style ends with its block, but a spoiler may go on. */
const LINE_BLOCKS: ReadonlySet<ContentToken["type"]> = new Set(["code-block", "quote", "heading", "subtext", "list", "table", "rule"]);

/** A `||` its own run of text doesn't pair. Told from the same text by being this very object. */
const BARS: ContentToken = { type: "text", value: "||" };

/** How many of `tokens`, and of those nested in them, are one of `which`. */
function countIn(tokens: ContentToken[], ...which: (ContentToken | undefined)[]): number {
  let count = 0;
  for (const token of tokens) {
    if (which.includes(token)) count++;
    mapNested(token, (inner) => {
      count += countIn(inner, ...which);
      return inner;
    });
  }
  return count;
}

/** The last spoiler in another run than the last of the `BARS`, and after it. */
function lastSpoilerApart(message: ContentToken[]): ContentToken | undefined {
  let last: ContentToken | undefined;
  let apart = false;
  const scan = (tokens: ContentToken[]) => {
    for (const token of tokens) {
      if (token === BARS) {
        last = undefined;
        apart = false;
      } else if (token.type === "spoiler") {
        if (apart) last = token;
      } else if (LINE_BLOCKS.has(token.type)) {
        apart = true;
        if (token.type === "table") continue;
        mapNested(token, (inner) => {
          scan(inner);
          apart = true;
          return inner;
        });
      }
    }
  };
  scan(message);
  return last;
}

/**
 * Lift out the spoilers that the inline styles can't cover: one with a card, media or a
 * block in it, and one that closes in another block than it opens in, whose every run of
 * tokens is then a spoiler of the same `group`. A message with none keeps its tokens.
 */
function liftSpoilers(tokens: ContentToken[]): ContentToken[] {
  let lifted = false;
  let groups = 0;
  const spoiler = (hidden: ContentToken[], group: number): SpoilerToken => ({
    type: "spoiler",
    tokens: hidden.every(isSpannable) ? hidden : trimEnds(collapseAroundBlocks(hidden)),
    group,
  });
  /** Without emptied text, or white space around a spoiler shown as a block. */
  const settle = (list: ContentToken[]): ContentToken[] => {
    const kept = list.filter((token) => token.type !== "text" || token.value !== "");
    kept.forEach((token, i) => {
      if (token.type === "spoiler" && !isSpannable(token)) trimAround(kept, i);
    });
    return kept;
  };

  /** Each run's own pairs, as the inline styles have them, and `BARS` for each mark left over. */
  const cut = (list: ContentToken[]): ContentToken[] => {
    const out: ContentToken[] = [];
    let run: Array<string | { atom: ContentToken }> = [];
    const tokenOf = (part: (typeof run)[number]): ContentToken => (typeof part === "string" ? { type: "text", value: part } : part.atom);
    const endRun = () => {
      // Around such a token the inline styles are read apart, and could pair a mark of a spoiler's.
      const apart = !run.every((part) => typeof part === "string" || isSpannable(part.atom));
      for (const part of cutSpoilers(run)) {
        if (typeof part === "string" || "atom" in part) {
          out.push(tokenOf(part));
        } else if ("hidden" in part) {
          lifted ||= apart;
          out.push(spoiler(part.hidden.map(tokenOf), groups++));
        } else {
          out.push(BARS);
        }
      }
      run = [];
    };
    for (const token of list) {
      if (!LINE_BLOCKS.has(token.type)) {
        run.push(token.type === "text" ? token.value : { atom: token });
        continue;
      }
      endRun();
      if (token.type === "quote") out.push(mapNested(token, (inner) => pair(cut(inner))));
      // A cell's `||` is what escapes left of it, so it closes nothing.
      else if (token.type === "table") out.push(mapNested(token, (cell) => cut(cell).map((t) => (t === BARS ? { ...t } : t))));
      else out.push(mapNested(token, cut));
    }
    endRun();
    return settle(out);
  };

  /**
   * The marks left over, two by two. As on Discord one opens a spoiler only in the text of
   * the message or quote itself, not in a list or a heading, and the next closes it wherever
   * it is. Discord pairs them all in order, so one that is left alone may have been meant
   * for a mark of a spoiler after it: all up to the last of those is hidden.
   */
  const pair = (message: ContentToken[]): ContentToken[] => {
    let left = countIn(message, BARS);
    const last = lastSpoilerApart(message);
    /** The mark that opened one stays text until it hides something. */
    let open: { mark: { type: "text"; value: string }; group: number } | undefined;
    const walk = (list: ContentToken[], opens: boolean): ContentToken[] => {
      const out: ContentToken[] = [];
      let hidden: ContentToken[] = [];
      const endHidden = () => {
        if (open && hidden.some((t) => t.type !== "text" || t.value.trim() !== "")) {
          lifted = true;
          open.mark.value = "";
          out.push(spoiler(hidden, open.group));
        } else {
          out.push(...hidden);
        }
        hidden = [];
      };
      for (const token of list) {
        if (token === BARS) {
          endHidden();
          left--;
          if (open) {
            if (open.mark.value) out.push(BARS);
            open = undefined;
            // Discord reads the rest of this line as the message's own text, in a list too.
            opens = true;
          } else if (opens && (left > 0 || last)) {
            open = { mark: { type: "text", value: "||" }, group: groups++ };
            out.push(open.mark);
          } else {
            out.push(BARS);
          }
        } else if (token.type !== "spoiler" && countIn([token], BARS, last) > 0) {
          endHidden();
          out.push(mapNested(token, (inner) => walk(inner, false)));
        } else if (open) {
          hidden.push(...(token.type === "spoiler" ? token.tokens : [token]));
          if (token !== last) continue;
          endHidden();
          open = undefined;
        } else {
          out.push(token);
        }
      }
      endHidden();
      return settle(out);
    };
    return walk(message, true);
  };

  const out = pair(cut(tokens));
  return lifted ? out : tokens;
}

const NO_SEALED_EMOJI: ReadonlyMap<string, SealedEmoji> = new Map();

/** Strip span sentinels from every string of every token but a text token's value, in place. */
function scrubSentinels(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      if (typeof v === "string") value[i] = stripSentinels(v);
      else scrubSentinels(v);
    });
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  for (const [key, v] of Object.entries(record)) {
    if (typeof v === "string") {
      if (!(record.type === "text" && key === "value")) record[key] = stripSentinels(v);
    } else scrubSentinels(v);
  }
}

function highlightText(
  text: string,
  term: string | undefined,
  emojiMap: Map<string, string>,
  imgClassName?: string,
  authorPubkey?: string,
  sealed?: ReadonlyMap<string, SealedEmoji>,
): ReactNode[] {
  // Inline emojis are clickable (open their source pack); the author is passed
  // so an unknown pack resolves over their relays.
  if (!term || !term.trim()) return emojify(text, emojiMap, imgClassName, true, authorPubkey, sealed);

  const needle = term.trim().toLowerCase();
  const out: ReactNode[] = [];
  const hay = text.toLowerCase();
  let from = 0;
  let key = 0;

  for (;;) {
    const idx = hay.indexOf(needle, from);
    if (idx === -1) {
      out.push(...emojify(text.slice(from), emojiMap, imgClassName, true, authorPubkey, sealed));
      break;
    }
    if (idx > from) out.push(...emojify(text.slice(from, idx), emojiMap, imgClassName, true, authorPubkey, sealed));
    out.push(
      <mark key={`hl-${key++}`} className="bg-primary/30 text-foreground rounded-[2px]">
        {emojify(text.slice(idx, idx + needle.length), emojiMap, imgClassName, true, authorPubkey, sealed)}
      </mark>,
    );
    from = idx + needle.length;
  }

  return out;
}

/** One visual emoji unit (ZWJ sequences, skin tones, flags, keycaps, tag sequences). */
const EMOJI_UNIT = [
  "(?:" +
  "(?:\\p{Emoji_Presentation}|\\p{Emoji}\\uFE0F)" +
  "[\\u{1F3FB}-\\u{1F3FF}]?" +
  "(?:\\u200D(?:\\p{Emoji_Presentation}|\\p{Emoji}\\uFE0F)[\\u{1F3FB}-\\u{1F3FF}]?)+" +
  ")",
  "(?:[\\u{1F1E6}-\\u{1F1FF}]{2})",
  "(?:[0-9#*]\\uFE0F\\u20E3)",
  "(?:\\u{1F3F4}[\\u{E0020}-\\u{E007E}]+\\u{E007F})",
  "(?:(?:\\p{Emoji_Presentation}|\\p{Emoji}\\uFE0F)[\\u{1F3FB}-\\u{1F3FF}]?)",
].join("|");

/** Matches a string of only emoji (unicode and/or custom shortcodes), max 10. */
const EMOJI_OR_CUSTOM_ONLY_REGEX = new RegExp(
  `^\\s*(?:(?:${CUSTOM_EMOJI_PATTERN}|${EMOJI_UNIT})\\s*){1,10}$`,
  "u",
);

function isOnlyEmojisOrCustom(text: string, emojiMap: Map<string, string>): boolean {
  if (!EMOJI_OR_CUSTOM_ONLY_REGEX.test(text)) return false;
  const shortcodeMatches = text.matchAll(CUSTOM_EMOJI_REGEX);
  for (const m of shortcodeMatches) {
    if (!emojiMap.has(m[1])) return false;
  }
  return true;
}

/** Counts emoji / custom-shortcode units in an emoji-only string. */
const EMOJI_OR_CUSTOM_UNIT_REGEX = new RegExp(`${CUSTOM_EMOJI_PATTERN}|${EMOJI_UNIT}`, "gu");
function countEmojiUnits(text: string): number {
  return [...text.matchAll(EMOJI_OR_CUSTOM_UNIT_REGEX)].length;
}

/**
 * Kinds whose imeta tags describe attached media. Includes NIP-17 rumors (14,
 * 15), whose encrypted attachments live only in `imeta`, and NIP-34 PRs/issues
 * (1618/1621).
 */
const MEDIA_IMETA_KINDS = new Set([1, 9, 11, 14, 15, 1111, 1222, 1244, 1618, 1621]);

/** Raw content length past which a message collapses behind "Read more" (~one screenful). */
const COLLAPSE_CHAR_THRESHOLD = 600;

const COLLAPSED_MAX_HEIGHT = 224;

const AUDIO_EXT_URL_REGEX = new RegExp(`\\.(${AUDIO_EXTS})(\\?[^\\s]*)?$`, "i");

/**
 * Treat `application/octet-stream` (and empty) as no MIME: Blossom reports it
 * for ciphertext, and it breaks `<source type>` and Firefox blob playback.
 */
function usableMime(m: string | undefined): string | undefined {
  if (!m || m.startsWith("application/octet-stream")) return undefined;
  return m;
}



/**
 * The body tokenizer's alternation: markdown image | BOLT11 | URL |
 * `nostr:` NIP-19 | bare/`@` NIP-19 | hashtag | Cashu | magnet | nsite | payment URI.
 * Compiled once; shared `lastIndex` is reset by {@link tokenizeSegment} (synchronous, non-reentrant).
 */
const SEGMENT_RE = new RegExp(
  // Markdown image `![alt](url)` first, so its wrapper is consumed.
  "!\\[[^[\\]]*\\]\\((https?:\\/\\/[^\\s)]+)\\)" +
  "|(?:lightning:)?(ln(?:bc|tb|bcrt|tbs)\\d*[munp]?1[023456789acdefghjklmnpqrstuvwxyz]+)" +
  // Scheme OR bare `domain.tld/path` (so a bech32 id inside a scheme-less link
  // can't split it into a mention); normalized to `https://` at use.
  `|(${LINK_TOKEN_PATTERN})` +
  "|nostr:(npub1|note1|nprofile1|nevent1|naddr1)([023456789acdefghjklmnpqrstuvwxyz]+)" +
  "|@?(npub1|note1|nprofile1|nevent1|naddr1)([023456789acdefghjklmnpqrstuvwxyz]+)" +
  `|(${HASHTAG_PATTERN})` +
  // New alternatives go last so the group numbers above are untouched.
  `|(${CASHU_TOKEN_PATTERN})` +
  "|(magnet:\\?[^\\s<>|]+)" +
  "|(nsite:\\/\\/[^\\s<>|]+)" +
  "|((?:bitcoin|lightning):[^\\s<>|\"]+)",
  "giu",
);

function ChatContentInner({ event, className, disableNoteEmbeds = false, highlight, contentOverride, noMentionAtPrefix = false, clampLines, documentMarkdown = false, everyoneMention = false }: ChatContentProps) {
  // Canonicalize links on render too (the preview unfurler fetches before any
  // click). `useContext`, not `useAppContext`, so this renders without a provider.
  const cleanLinks =
    useAppConfigField("stripTrackingParams") ?? defaultConfig.stripTrackingParams;

  // Coloured runs and shared times (Vector's `color`/`time` tags) count code points of the
  // content as sent, so an override of other text carries none of them.
  const marked = useMemo(() => {
    if (!hasSpanTags(event.tags)) return undefined;
    if (contentOverride !== undefined && contentOverride !== event.content) return undefined;
    return markTextSpans(event.content, readTextSpans(event.tags, event.content));
  }, [event.tags, event.content, contentOverride]);

  const rawTokens = useMemo(() => {
    // Span edges ride the text as sentinels, which the tokenizer and markdown carry through.
    const text = marked?.text ?? contentOverride ?? event.content;
    // The dialect is part of the cache identity.
    const cacheKey = `${documentMarkdown ? "doc" : "msg"}:${cleanLinks ? "c" : "r"}:${event.id}`;
    const cached = TOKEN_CACHE.get(cacheKey);
    if (cached && cached.content === text) return cached.tokens;

    // Imeta media declared out-of-band (Vector/0xChat/Concord: ciphertext URL
    // often ONLY in imeta): classifies extension-less URLs and emits embeds for
    // non-inline media.
    const isMediaImetaKind = MEDIA_IMETA_KINDS.has(event.kind);
    const imetaByUrl = isMediaImetaKind
      ? parseImetaMap(event.tags)
      : new Map<string, ImetaEntry>();
    // An emoji's `imeta` describes no attachment (CORD-04 §11).
    for (const url of emojiImetaUrls(event.tags)) imetaByUrl.delete(url);
    // NIP-17 kind-15 has no imeta: URL is the content, metadata in top-level
    // tags. Synthesize an imeta entry.
    if (event.kind === KIND_DM_FILE && !imetaByUrl.has(text.trim())) {
      const fileEntry = parseFileMessageTags(text.trim(), event.tags);
      if (fileEntry) imetaByUrl.set(fileEntry.url, fileEntry);
    }
    const imetaMimeByUrl = new Map<string, string>();
    for (const [u, entry] of imetaByUrl) {
      const safe = sanitizeUrl(u);
      const mime = usableMime(entry.mime);
      if (safe && mime) imetaMimeByUrl.set(safe, mime);
    }

    // `m`, else URL extension, else `name` extension; octet-stream is skipped.
    const imageMimeFor = (entry: { mime?: string; url: string; name?: string }): string | undefined => {
      const explicit = usableMime(entry.mime);
      if (explicit) return explicit;
      const fromUrl = extOfUrl(entry.url);
      const urlMime = fromUrl ? usableMime(mimeFromExt(fromUrl)) : undefined;
      if (urlMime) return urlMime;
      const fromName = entry.name ? entry.name.split(".").pop()?.toLowerCase() : undefined;
      return fromName ? usableMime(mimeFromExt(fromName)) : undefined;
    };

    const cleanUrl = (url: string) => (cleanLinks ? stripTrackingParams(url) : url);

    // Invites already carded in place, and mid-sentence ones whose card goes after the text.
    const cardedInvites = new Set<string>();
    const trailingInvites: string[] = [];

    /** `styles` are those the run opened before `segment`. */
    const tokenizeSegment = (segment: string, styles: Set<string>): ContentToken[] => {
      const regex = SEGMENT_RE;
      regex.lastIndex = 0;

      const out: ContentToken[] = [];
      let lastIndex = 0;
      let match: RegExpExecArray | null;

      while ((match = regex.exec(segment)) !== null) {
        let [fullMatch] = match;
        const mdImageUrl = match[1];
        const bolt11 = match[2];
        let url = mdImageUrl ?? match[3];
        const forceImage = Boolean(mdImageUrl);
        const hashtag = match[8];
        const cashu = match[9];
        const magnet = match[10];
        const nsite = match[11];
        const payment = match[12];
        const { 4: nostrPrefix, 5: nostrData, 6: barePrefix, 7: bareData } = match;
        const index = match.index;

        if (index > lastIndex) {
          const value = segment.substring(lastIndex, index);
          trackStyles(styles, value);
          out.push({ type: "text", value });
        }

        if (bolt11) {
          out.push({ type: "lightning-invoice", invoice: bolt11.toLowerCase() });
        } else if (magnet) {
          const trimmed = withoutTrailingPunctuation(magnet);
          const lineRest = segment.substring(index + trimmed.length).split("\n", 1)[0];
          out.push(
            !isMagnetUri(trimmed) ? { type: "text", value: trimmed }
              : lineRest.trim() === "" ? { type: "magnet-embed", url: trimmed }
              : { type: "magnet-link", url: trimmed },
          );
          lastIndex = index + trimmed.length;
          continue;
        } else if (nsite) {
          const trimmed = withoutTrailingPunctuation(nsite);
          out.push(isNsiteUrl(trimmed) ? { type: "nsite-link", url: trimmed } : { type: "text", value: trimmed });
          lastIndex = index + trimmed.length;
          continue;
        } else if (payment) {
          const trimmed = withoutTrailingPunctuation(payment);
          out.push(isPaymentUri(trimmed) ? { type: "payment-link", url: trimmed } : { type: "text", value: trimmed });
          lastIndex = index + trimmed.length;
          continue;
        } else if (cashu) {
          // Only if it decodes; otherwise a `cashu`-lookalike renders verbatim.
          out.push(
            parseCashuToken(cashu)
              ? { type: "cashu-token", raw: cashu }
              : { type: "text", value: cashu },
          );
        } else if (url) {
          // A markdown image's is delimited by `)`, with nothing after it.
          if (!forceImage) url = fullMatch = linkAddress(url, styles);

          // A bare `name.ext/…` is a link only under a real suffix (`package.json/x` is a path).
          if (!/^(?:https?|wss?):\/\//i.test(url) && !isIcannHost(url.slice(0, url.indexOf("/")).toLowerCase())) {
            out.push({ type: "text", value: fullMatch });
            lastIndex = index + fullMatch.length;
            continue;
          }

          // Discord's `<url>`: a plain link with its embed suppressed, brackets hidden.
          const bracketed = !forceImage && index > lastIndex && segment[index - 1] === "<" &&
            segment[index + fullMatch.length] === ">";
          if (bracketed) {
            const prev = out[out.length - 1];
            if (prev?.type === "text") {
              prev.value = prev.value.slice(0, -1);
              if (!prev.value) out.pop();
            }
            fullMatch += ">";
          }

          // Scheme-less links get `https://`; `fullMatch` stays the source span.
          if (!/^(?:https?|wss?):\/\//i.test(url)) url = `https://${url}`;

          // Canonicalize before anything classifies or fetches. imeta URLs are matched
          // by exact string, so they're skipped.
          if (!imetaByUrl.has(url)) url = cleanUrl(url);

          if (/^wss?:\/\//i.test(url)) {
            const group = parseGroupAddress(url);
            const isEndOfLine = !bracketed && !/^[^\n]*\S/.test(segment.substring(index + fullMatch.length));
            out.push(group ? groupRouteToken(url, group, isEndOfLine) : { type: "relay-link", url });
            lastIndex = index + fullMatch.length;
            continue;
          }

          if (bracketed) {
            const selfTarget = isInviteUrl(url) ? null : parseSelfLink(url);
            out.push(
              selfTarget?.kind === "profile" ? { type: "mention", pubkey: selfTarget.pubkey }
                : selfTarget?.kind === "chat" ? { type: "self-link", url, path: selfTarget.path }
                : { type: "inline-link", url },
            );
            lastIndex = index + fullMatch.length;
            continue;
          }

          // Images by extension or imeta MIME (extension-less/encrypted Blossom URLs).
          const inlineImeta = imetaByUrl.get(url);
          const inlineImetaMime = inlineImeta ? imageMimeFor(inlineImeta) : undefined;
          // A pasted .torrent link is a card only alone on its line, like any preview.
          const torrent = !forceImage && isTorrentAttachment(url, inlineImetaMime, inlineImeta?.name)
            && (Boolean(inlineImeta) || segment.substring(index + fullMatch.length).split("\n", 1)[0].trim() === "");
          const isImetaImage = inlineImetaMime?.startsWith("image/") ?? false;
          if (!torrent && (forceImage || IMAGE_URL_REGEX.test(url) || isImetaImage)) {
            if (out.length > 0) {
              const prev = out[out.length - 1];
              if (prev.type === "text") {
                prev.value = prev.value.trimEnd();
              }
            }
            out.push({
              type: "image-embed",
              url,
              encryption: inlineImeta?.encryption,
              mime: inlineImetaMime,
              dim: inlineImeta?.dim,
              blurhash: inlineImeta?.blurhash,
              fallbacks: inlineImeta?.fallbacks,
              alt: inlineImeta?.alt,
              spoiler: inlineImeta?.spoiler,
              thumb: previewOf(url, inlineImeta?.thumbnail),
              name: inlineImeta?.name,
            });
            lastIndex = index + fullMatch.length;
            const leadingWs = segment.substring(lastIndex).match(/^\s+/);
            if (leadingWs) lastIndex += leadingWs[0].length;
            continue;
          }

          // Video/audio by extension or imeta MIME, carrying decryption params.
          const imetaMime = inlineImetaMime ?? imetaMimeByUrl.get(url);
          const isImetaMedia = imetaMime?.startsWith("audio/") || imetaMime?.startsWith("video/");
          // Armada's webxdc URLs end `.xdc`; Vector's are extension-less, known only by
          // imeta MIME or `webxdc` uuid.
          const isInlineWebxdc = isWebxdcMime(imetaMime) || Boolean(inlineImeta?.webxdc);
          if (!torrent && (EMBED_MEDIA_URL_REGEX.test(url) || isImetaMedia || isInlineWebxdc)) {
            if (out.length > 0) {
              const prev = out[out.length - 1];
              if (prev.type === "text") {
                prev.value = prev.value.trimEnd();
              }
            }
            out.push({
              type: "media-embed",
              url,
              encryption: inlineImeta?.encryption,
              mime: isInlineWebxdc && !isWebxdcMime(imetaMime) ? WEBXDC_MIME : imetaMime,
              fallbacks: inlineImeta?.fallbacks,
            });
            lastIndex = index + fullMatch.length;
            const leadingWs = segment.substring(lastIndex).match(/^\s+/);
            if (leadingWs) lastIndex += leadingWs[0].length;
            continue;
          }

          if (torrent || (inlineImeta && !inlineImeta.webxdc && !isWebxdcMime(imetaMime))) {
            if (out.length > 0) {
              const prev = out[out.length - 1];
              if (prev.type === "text") {
                prev.value = prev.value.trimEnd();
              }
            }
            out.push({
              type: "file-embed",
              url,
              encryption: inlineImeta?.encryption,
              mime: imetaMime ?? inlineImeta?.mime,
              name: inlineImeta?.name ?? (torrent ? filenameFromUrl(url, imetaMime) : undefined),
              size: inlineImeta?.size ? Number(inlineImeta.size) : undefined,
              thumbnail: inlineImeta?.thumbnail,
              fallbacks: inlineImeta?.fallbacks,
            });
            lastIndex = index + fullMatch.length;
            const leadingWs = segment.substring(lastIndex).match(/^\s+/);
            if (leadingWs) lastIndex += leadingWs[0].length;
            continue;
          }

          // Preview card only when nothing follows the URL on its line.
          const afterUrl = segment.substring(index + fullMatch.length);
          const nextNewline = afterUrl.indexOf("\n");
          const lineSuffix = nextNewline === -1 ? afterUrl : afterUrl.substring(0, nextNewline);
          const isEndOfLine = lineSuffix.trim() === "";

          const isInvite = isInviteUrl(url);
          // Links into this app route internally. Before the njump unfold, which would
          // claim `/dm/npub1…/m/<id>` by its npub. Invites have their own card.
          const selfTarget = isInvite ? null : parseSelfLink(url);
          // Event/naddr URLs unfold to a rich card with a source back-link. Not
          // invites (encrypted content).
          const nostrFromUrl = isInvite || selfTarget ? null : extractNostrFromUrl(url);
          const giftFrom = isEndOfLine ? parseGiftUrl(url) : undefined;
          if (giftFrom) {
            out.push({ type: "gift-embed", url, from: giftFrom });
          } else if (selfTarget?.kind === "profile") {
            out.push({ type: "mention", pubkey: selfTarget.pubkey });
          } else if (selfTarget?.kind === "chat" && isEndOfLine) {
            out.push({ type: "self-chat-embed", url, route: selfTarget.route, path: selfTarget.path });
          } else if (selfTarget?.kind === "chat") {
            out.push({ type: "self-link", url, path: selfTarget.path });
          } else if (isEndOfLine && isInvite) {
            cardedInvites.add(url);
            out.push({ type: "invite-embed", url });
          } else if (isInvite) {
            // Never a generic naddr card: an invite's naddr points at encrypted content.
            out.push({ type: "inline-link", url });
            if (!maybeInSpoiler(text, fullMatch)) trailingInvites.push(url);
          } else if (isEndOfLine && isBuzzInviteUrl(url)) {
            // Buzz / NIP-29 invite (`/invite/<code>`); never collides with Concord's naddr.
            out.push({ type: "buzz-invite-embed", url });
          } else if (isBuzzInviteUrl(url)) {
            out.push({ type: "inline-link", url });
          } else if (nostrFromUrl?.kind === "addr") {
            out.push({ type: "naddr-embed", addr: nostrFromUrl.addr, relays: nostrFromUrl.relays, url });
          } else if (nostrFromUrl?.kind === "event") {
            out.push({
              type: "nevent-embed",
              eventId: nostrFromUrl.eventId,
              relays: nostrFromUrl.relays,
              author: nostrFromUrl.author,
              sourceUrl: url,
            });
          } else if (isEndOfLine) {
            out.push({ type: "link-embed", url });
          } else {
            out.push({ type: "inline-link", url });
          }
        } else if ((nostrPrefix && nostrData) || (barePrefix && bareData)) {
          const prefix = nostrPrefix || barePrefix;
          const data = nostrData || bareData;
          try {
            const nostrId = `${prefix}${data}`;
            const decoded = nip19.decode(nostrId);

            if (decoded.type === "npub") {
              out.push({ type: "mention", pubkey: decoded.data });
            } else if (decoded.type === "nprofile") {
              out.push({ type: "mention", pubkey: decoded.data.pubkey });
            } else if (decoded.type === "note") {
              out.push({ type: "nevent-embed", eventId: decoded.data as string });
            } else if (decoded.type === "nevent") {
              out.push({
                type: "nevent-embed",
                eventId: decoded.data.id,
                relays: decoded.data.relays,
                author: decoded.data.author,
              });
            } else if (decoded.type === "naddr") {
              const relay = decoded.data.kind === KIND_GROUP_METADATA
                ? normalizeRelayUrl(decoded.data.relays?.[0] ?? "")
                : undefined;
              if (relay) {
                // NIP-29's `?invite=` suffix sits outside the bech32 match.
                const suffix = segment.substring(index + fullMatch.length).match(/^\?invite=[^\s<>|"]*/);
                let inviteCode: string | undefined;
                if (suffix) {
                  const start = fullMatch.length + "?invite=".length;
                  fullMatch = linkAddress(fullMatch + suffix[0], styles);
                  const code = fullMatch.slice(start);
                  try {
                    inviteCode = decodeURIComponent(code) || undefined;
                  } catch {
                    inviteCode = code;
                  }
                  regex.lastIndex = index + fullMatch.length;
                }
                const group = { relay, groupId: decoded.data.identifier, inviteCode };
                out.push(groupRouteToken(fullMatch, group, true));
              } else {
                out.push({ type: "naddr-embed", ...splitAddr(decoded.data) });
              }
            } else {
              out.push({ type: "nostr-link", id: nostrId, raw: fullMatch });
            }
          } catch {
            out.push({ type: "text", value: fullMatch });
          }
        } else if (hashtag) {
          const tag = hashtag.slice(1);
          out.push({ type: "hashtag", tag, raw: hashtag });
        }

        lastIndex = index + fullMatch.length;
      }

      if (lastIndex < segment.length) {
        const value = segment.substring(lastIndex);
        trackStyles(styles, value);
        out.push({ type: "text", value });
      }
      return out;
    };

    // Extract `inline code` first so code is never linkified, then split
    // `[text](url)` before URL tokenizing.
    const tokenizeRun = (run: string): ContentToken[] => {
      const out: ContentToken[] = [];
      const styles = new Set<string>();
      for (const seg of splitInlineCode(run)) {
        if (seg.code) {
          out.push({ type: "inline-code", code: seg.value });
          continue;
        }
        for (const part of splitMarkdownLinks(seg.value)) {
          if (part.type === "link") {
            out.push({ type: "md-link", text: part.text, url: cleanUrl(part.url) });
          } else if (part.type === "spoof") {
            // Its source, with each URL an inline link: the label is tokenized apart so a
            // URL in it can't run on into `](`, and nothing in it unfurls into a card.
            out.push({ type: "text", value: "[" });
            for (const t of tokenizeSegment(part.text, styles)) {
              const url = t.type.endsWith("-embed") && "url" in t ? t.url : undefined;
              out.push(url ? { type: "inline-link", url } : t);
            }
            out.push({ type: "text", value: "](" }, { type: "inline-link", url: cleanUrl(part.url) }, { type: "text", value: ")" });
          } else {
            out.push(...tokenizeSegment(part.value, styles));
          }
        }
      }
      return out;
    };

    // Markdown block pass first; media inside quotes demotes to plain links.
    const blockTokens = (blocks: MdBlock[]): ContentToken[] => {
      const out: ContentToken[] = [];
      for (const block of blocks) {
        if (block.type === "code") {
          out.push({ type: "code-block", code: block.code, lang: block.lang });
        } else if (block.type === "quote") {
          out.push({ type: "quote", tokens: collapseAroundBlocks(blockTokens(block.blocks)) });
        } else if (block.type === "heading") {
          out.push({ type: "heading", level: block.level, tokens: tokenizeRun(block.text) });
        } else if (block.type === "subtext") {
          out.push({ type: "subtext", tokens: tokenizeRun(block.text) });
        } else if (block.type === "list") {
          out.push(listToken(block, tokenizeRun));
        } else if (block.type === "table") {
          out.push({
            type: "table",
            align: block.align,
            header: block.header.map(tokenizeRun),
            rows: block.rows.map((row) => row.map(tokenizeRun)),
          });
        } else if (block.type === "rule") {
          out.push({ type: "rule" });
        } else {
          out.push(...tokenizeRun(block.text));
        }
      }
      return out;
    };
    let result = blockTokens(splitMarkdownBlocks(text, documentMarkdown));

    const qTagMap = new Map<string, { relay?: string; author?: string }>();
    for (const tag of event.tags) {
      if (tag[0] === "q" && tag[1]) {
        qTagMap.set(tag[1], { relay: tag[2] || undefined, author: tag[3] || undefined });
      }
    }
    if (qTagMap.size > 0) {
      for (const token of result) {
        if (token.type === "nevent-embed") {
          const qInfo = qTagMap.get(token.eventId);
          if (qInfo) {
            if ((!token.relays || token.relays.length === 0) && qInfo.relay) {
              token.relays = [qInfo.relay];
            }
            if (!token.author && qInfo.author) {
              token.author = qInfo.author;
            }
          }
        }
      }
    }

    // Embeds for imeta media not found inline (Concord/Vector attachments).
    if (isMediaImetaKind) {
      const renderedUrls = new Set(
        result.flatMap((t) =>
          t.type === "media-embed" || t.type === "image-embed" || t.type === "file-embed" ? [t.url] : [],
        ),
      );
      for (const [rawUrl, entry] of imetaByUrl) {
        const url = sanitizeUrl(rawUrl);
        if (!url || renderedUrls.has(url)) continue;
        const mime = imageMimeFor(entry);
        const torrent = isTorrentAttachment(url, mime, entry.name);
        if (!torrent && mime?.startsWith("image/")) {
          result.push({ type: "image-embed", url, encryption: entry.encryption, mime, dim: entry.dim, blurhash: entry.blurhash, fallbacks: entry.fallbacks, alt: entry.alt, spoiler: entry.spoiler, thumb: previewOf(url, entry.thumbnail), name: entry.name });
          renderedUrls.add(url);
        } else if (!torrent && (mime?.startsWith("audio/") || mime?.startsWith("video/"))) {
          result.push({ type: "media-embed", url, encryption: entry.encryption, mime, fallbacks: entry.fallbacks });
          renderedUrls.add(url);
        } else if (!torrent && (isWebxdcMime(mime) || entry.webxdc)) {
          // imeta-only webxdc (Vector): becomes an XdcAttachment card via isXdc; MIME
          // normalized for the uuid-only case.
          result.push({
            type: "media-embed",
            url,
            encryption: entry.encryption,
            mime: isWebxdcMime(mime) ? mime : WEBXDC_MIME,
            fallbacks: entry.fallbacks,
          });
          renderedUrls.add(url);
        } else {
          result.push({
            type: "file-embed",
            url,
            encryption: entry.encryption,
            mime: mime ?? entry.mime,
            name: entry.name,
            size: entry.size ? Number(entry.size) : undefined,
            thumbnail: entry.thumbnail,
            fallbacks: entry.fallbacks,
          });
          renderedUrls.add(url);
        }
      }
    }

    // Not in a document, where two `||` paragraphs apart are more likely code than a spoiler.
    if (!documentMarkdown && text.includes("|")) result = liftSpoilers(result);

    for (const url of trailingInvites) {
      if (cardedInvites.has(url)) continue;
      cardedInvites.add(url);
      result.push({ type: "invite-embed", url });
    }

    trimEnds(collapseAroundBlocks(result));

    // Only text leaves read span edges; anywhere else an edge would be a stray glyph.
    if (marked) scrubSentinels(result);

    return cacheTokens(
      cacheKey,
      text,
      result.filter((t) => !(t.type === "text" && t.value === "")),
    );
  }, [event, marked, contentOverride, documentMarkdown, cleanLinks]);

  // `@name` mentions via `p` tags (Buzz/legacy); NIP-27 is handled by the tokenizer.
  const mentions = useMentionNameMap(event);
  const everyoneTokens = useMemo(
    () => everyoneMention ? applyEveryoneMentions(rawTokens) : rawTokens,
    [rawTokens, everyoneMention],
  );
  const tokens = useMemo(
    () => applyTextMentions(everyoneTokens, mentions),
    [everyoneTokens, mentions],
  );

  // Merge the viewer's emojis so shortcodes render when the event omits the tag.
  const { emojis: viewerEmojis } = useCustomEmojis();
  // `#channel` → local channel, else a Ditto hashtag link.
  const channelNav = useChannelNav();
  // Held media (mediaHold.ts) is never fetched: no images, no previews, until the
  // reader loads this message's media.
  const mediaHeld = useMediaHeld(event.pubkey);
  const authorBlocked = useAuthorBlocked(event.pubkey);
  const mediaLoaded = useMessageRevealed(event.id);
  const holdMedia = mediaHeld && !mediaLoaded;
  const loadMedia = useCallback(() => revealMessageMedia(event.id), [event.id]);
  // Per URL: the sender's hold, or a host the viewer doesn't know. Undefined = loads;
  // otherwise the host to name on the card (empty when the SENDER is why).
  const urlHold = useMediaUrlHold(event.pubkey, event.id);
  const heldReason = (url: string): string | undefined => {
    if (!urlHold(url)) return undefined;
    return mediaHeld ? "" : mediaHost(url) ?? url;
  };
  // A loaded URL that was held stays in its opened card, which can collapse it again.
  const hideMedia = useCallback(() => hideMessageMedia(event.id), [event.id]);
  const wasHeld = useMediaUrlHold(event.pubkey, undefined);
  const openedReason = (url: string): string | undefined => {
    if (!mediaLoaded || !wasHeld(url)) return undefined;
    return mediaHeld ? "" : mediaHost(url) ?? url;
  };
  const framed = (key: Key, kind: "image" | "video" | "audio", reason: string | undefined, media: ReactNode, count?: number) =>
    reason === undefined ? media : (
      <HeldMedia key={key} kind={kind} count={count} host={reason || undefined} blocked={authorBlocked} onLoad={loadMedia} onCollapse={hideMedia}>
        {media}
      </HeldMedia>
    );

  // Custom emoji are exempt from the sender hold; only a blocked author's stay text.
  const holdEmoji = authorBlocked && !mediaLoaded;

  // Themes and sticker packs sent privately ride on the message itself.
  const privateItems = useMemo(
    () => parsePrivateItems({ kind: event.kind, pubkey: event.pubkey, tags: event.tags }),
    [event.kind, event.pubkey, event.tags],
  );

  // A community emoji is read only from a Concord rumor (CORD-04 §11): in a DM, a NIP-29
  // group or a public note it stays text, as no member stands behind it there.
  const chatScope = useContext(ChatScopeContext);
  const inPublicNote = useContext(PublicNoteContext);
  const sealedAllowed = chatScope?.kind === "concord" && !inPublicNote;
  const { emojiMap, sealedEmoji } = useMemo(() => {
    const map = new Map<string, string>();
    let carried: ReadonlyMap<string, SealedEmoji> = NO_SEALED_EMOJI;
    // Shortcodes the rumor claims but that stay text, so the viewer's own palette doesn't fill them.
    const asWritten = new Set<string>();
    if (!holdEmoji) {
      // The rumor's own emoji: encrypted ones with every key, plain NIP-30 ones, never
      // a malformed one (CORD-04 §11), each drawn with the keys this rumor carries.
      const { sealed, plain, rejected } = readRumorEmoji(event.tags);
      if (sealedAllowed) {
        carried = sealed;
        for (const [code, e] of sealed) map.set(code, e.pointer.url);
      } else {
        for (const code of sealed.keys()) asWritten.add(code);
      }
      for (const code of rejected) asWritten.add(code);
      for (const [code, url] of plain) map.set(code, url);
    }
    for (const e of viewerEmojis) {
      if (!map.has(e.shortcode) && !asWritten.has(e.shortcode)) {
        map.set(e.shortcode, e.url);
      }
    }
    return { emojiMap: map, sealedEmoji: carried };
  }, [event.tags, viewerEmojis, holdEmoji, sealedAllowed]);

  // A NIP-17 kind 15 carries its file's metadata (and decryption key, and webxdc
  // topic) in top-level tags, as the tokenizer reads it; the renderer needs it too.
  const imetaMap = useMemo(() => {
    const map = parseImetaMap(event.tags);
    if (event.kind === KIND_DM_FILE) {
      const entry = parseFileMessageTags(event.content.trim(), event.tags);
      if (entry && !map.has(entry.url)) map.set(entry.url, entry);
    }
    return map;
  }, [event.kind, event.content, event.tags]);

  const groupedTokens = useMemo(() => groupImages(tokens), [tokens]);

  /** The lightbox's images, and where in it those of each token begin. */
  const { allImages, imageIndex } = useMemo(() => {
    const allImages: ImageRef[] = [];
    const imageIndex = new Map<ContentToken, number>();
    const add = (tokens: ContentToken[], hidden: boolean) => {
      for (const t of tokens) {
        if (t.type === "spoiler") add(t.tokens, true);
        if (t.type !== "image-embed" && t.type !== "image-gallery") continue;
        imageIndex.set(t, allImages.length);
        const images = t.type === "image-embed" ? [imageRefOf(t)] : t.urls;
        allImages.push(...(hidden ? images.map((image) => ({ ...image, spoiler: true })) : images));
      }
    };
    add(groupedTokens, false);
    return { allImages, imageIndex };
  }, [groupedTokens]);

  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const closeLightbox = useCallback(() => setLightboxIndex(null), []);
  const goNext = useCallback(
    () => setLightboxIndex((p) => (p !== null ? (p + 1) % allImages.length : null)),
    [allImages.length],
  );
  const goPrev = useCallback(
    () => setLightboxIndex((p) => (p !== null ? (p - 1 + allImages.length) % allImages.length : null)),
    [allImages.length],
  );

  // A held message whose only holdable content is previews/embeds has no HeldMedia
  // card to carry Load, so it gets a trailing one.
  const heldPreviewsOnly = useMemo(() => {
    const held = groupedTokens.flatMap((t) => (t.type === "spoiler" ? t.tokens : [t]));
    return !held.some((t) => HELD_CARD_TOKENS.has(t.type)) && held.some((t) => HELD_PREVIEW_TOKENS.has(t.type));
  }, [groupedTokens]);

  // The lifted spoilers uncovered so far, for as long as the message says the same.
  const [uncovered, setUncovered] = useState<{ of: ContentToken[]; groups: number[] }>({ of: [], groups: [] });
  const uncoveredGroups = uncovered.of === rawTokens ? uncovered.groups : [];

  const isEmojiOnly = groupedTokens.length === 1
    && groupedTokens[0].type === "text"
    && isOnlyEmojisOrCustom(stripSentinels(groupedTokens[0].value), emojiMap);
  const isSingleEmoji = isEmojiOnly
    && groupedTokens[0].type === "text"
    && countEmojiUnits(stripSentinels(groupedTokens[0].value)) === 1;

  // A line clamp breaks block media, so only for inline-only content.
  const clampSafe = clampLines != null && !isEmojiOnly && groupedTokens.every((t) =>
    t.type === "text" || t.type === "inline-code" || t.type === "quote"
    || t.type === "text-mention" || t.type === "everyone-mention"
    || t.type === "nevent-embed" || t.type === "naddr-embed"
  );
  const clampClass = clampSafe
    ? clampLines === 1 ? "line-clamp-1"
    : clampLines === 2 ? "line-clamp-2"
    : clampLines === 3 ? "line-clamp-3"
    : clampLines === 4 ? "line-clamp-4"
    : clampLines === 5 ? "line-clamp-5"
    : "line-clamp-6"
    : undefined;

  // Also the demoted rendering for media/embeds inside quotes.
  const inlineLink = (key: React.Key, url: string) => {
    const safe = sanitizeUrl(url);
    if (!safe) return <span key={key}>{url}</span>;
    return (
      <a
        key={key}
        href={safe}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary hover:underline break-all"
        onClick={(e) => e.stopPropagation()}
      >
        {url}
      </a>
    );
  };

  /** In-app link via the router, labeled with the shortened path (ids are opaque). */
  const selfLink = (key: React.Key, url: string, path: string) => (
    <Link
      key={key}
      to={path}
      title={url}
      data-copy-url={url}
      className="text-primary hover:underline break-all"
      onClick={(e) => e.stopPropagation()}
    >
      {selfLinkLabel(path)}
    </Link>
  );

  const emojiImgClass = isEmojiOnly
    ? cn("inline object-contain align-text-bottom", isSingleEmoji ? "h-12 w-12" : "h-10 w-10")
    : undefined;
  const plainLeaf = (leaf: string) => highlightText(leaf, highlight, emojiMap, emojiImgClass, event.pubkey, sealedEmoji);
  // A fresh walk each render: leaves report in document order, then paint once all have.
  // A search highlight keeps its own look, so colour stands down while one is shown.
  const painter = marked || event.content.includes("<t:")
    ? new SpanPainter(marked, !highlight?.trim(), emojiMap, plainLeaf)
    : undefined;
  const renderLeaf = painter ? (leaf: string, spoiler: boolean) => painter.leaf(leaf, spoiler) : plainLeaf;

  /**
   * Render a token list. Runs of spannable tokens are parsed for inline
   * markdown as one, with the non-text tokens as atoms.
   */
  const renderTokens = (tokens: ContentToken[], keyPrefix: string, inQuote = false, inSpoiler = false): ReactNode[] => {
    const out: ReactNode[] = [];
    let i = 0;
    while (i < tokens.length) {
      let j = i;
      while (j < tokens.length && isSpannable(tokens[j])) j++;
      if (j <= i + 1) {
        out.push(renderToken(tokens[i], `${keyPrefix}${i}`, inQuote, inSpoiler));
        i++;
      } else {
        const parts = tokens.slice(i, j).map((t) => (t.type === "text" ? t.value : { atom: t }));
        out.push(
          <Fragment key={`${keyPrefix}${i}`}>
            {renderInlineNodes(
              parseInlineRun(parts),
              renderLeaf,
              `${keyPrefix}${i}-`,
              (atom: ContentToken, key) => renderToken(atom, key, inQuote, inSpoiler),
              inSpoiler,
            )}
          </Fragment>,
        );
        i = j;
      }
    }
    return out;
  };

  /** In quotes, block tokens demote to links. */
  const renderToken = (token: ContentToken, key: React.Key, inQuote: boolean, inSpoiler: boolean): ReactNode => {
    switch (token.type) {
      case "text":
        return (
          <span key={key}>
            {renderInlineNodes(parseInline(token.value), renderLeaf, `${key}-`, undefined, inSpoiler)}
          </span>
        );
      case "spoiler": {
        const { group } = token;
        return (
          <Spoiler
            key={key}
            block={!isSpannable(token)}
            revealed={uncoveredGroups.includes(group)}
            onReveal={() => setUncovered({ of: rawTokens, groups: [...uncoveredGroups, group] })}
          >
            {renderTokens(token.tokens, `${key}-x`, inQuote, true)}
          </Spoiler>
        );
      }
      case "everyone-mention":
        return (
          <span
            key={key}
            className="inline-flex rounded bg-primary/15 px-1 font-medium text-primary"
          >
            {token.raw}
          </span>
        );
      case "code-block":
        return <CodeBlock key={key} code={token.code} lang={token.lang} />;
      case "inline-code":
        return <InlineCode key={key} code={token.code} />;
      case "quote":
        return (
          <blockquote
            key={key}
            className="my-0.5 border-l-[3px] border-chrome pl-2.5 text-foreground/90"
          >
            {renderTokens(token.tokens, `${key}-q`, true, inSpoiler)}
          </blockquote>
        );
      case "md-link": {
        const safe = sanitizeUrl(token.url);
        if (!safe) return <span key={key}>{token.text}</span>;
        return <MdLink key={key} text={token.text} href={safe} />;
      }
      case "heading":
        return (
          <div
            key={key}
            role="heading"
            aria-level={token.level}
            className={cn(
              "mb-1 mt-3 font-bold leading-snug first:mt-0",
              token.level === 1 ? "text-lg" : token.level === 2 ? "text-base" : "text-sm",
            )}
          >
            {renderTokens(token.tokens, `${key}-h`, true, inSpoiler)}
          </div>
        );
      case "subtext":
        return (
          <div key={key} className="text-xs leading-snug text-muted-foreground">
            {renderTokens(token.tokens, `${key}-st`, true, inSpoiler)}
          </div>
        );
      case "list": {
        const renderList = (list: ListToken, listKey: string, depth: number): React.ReactNode => {
          const items = list.items.map((item, j) => {
            const child = list.children?.[j];
            return (
              <li key={`${listKey}-li${j}`}>
                {renderTokens(item, `${listKey}-li${j}-`, true, inSpoiler)}
                {child && renderList(child, `${listKey}-li${j}-l`, depth + 1)}
              </li>
            );
          });
          // whitespace-normal: pre-wrap would render markup line breaks between <li>s.
          const className = cn("space-y-0.5 whitespace-normal ps-[1.5em]", depth === 0 ? "my-1" : "mt-0.5");
          return list.ordered
            ? <ol key={listKey} start={list.start} className={cn("list-decimal", className)} style={orderedListIndent(list)}>{items}</ol>
            : <ul key={listKey} className={cn(depth % 2 ? "list-[circle]" : "list-disc", className)}>{items}</ul>;
        };
        return renderList(token, String(key), 0);
      }
      case "table": {
        const cellClass = (c: number) => cn(
          "border border-chrome px-2 py-1 align-top",
          token.align[c] === "center" ? "text-center" : token.align[c] === "right" ? "text-right" : "text-left",
        );
        // whitespace-normal: pre-wrap would render markup line breaks between cells.
        return (
          <div key={key} className="my-1 max-w-full overflow-x-auto whitespace-normal">
            <table className="border-collapse">
              <thead>
                <tr className="bg-muted/50">
                  {token.header.map((cell, c) => (
                    <th key={c} className={cn(cellClass(c), "font-semibold")}>
                      {renderTokens(cell, `${key}-h${c}-`, true, inSpoiler)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {token.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} className={cellClass(c)}>
                        {renderTokens(cell, `${key}-r${r}c${c}-`, true, inSpoiler)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "rule":
        return <hr key={key} className="my-2 border-chrome" />;
      case "image-embed": {
        if (inQuote) return inlineLink(key, token.url);
        const held = heldReason(token.url) ?? (token.thumb ? heldReason(token.thumb) : undefined);
        if (held !== undefined) return <HeldMedia key={key} kind="image" host={held || undefined} blocked={authorBlocked} onLoad={loadMedia} />;
        const opened = openedReason(token.url) ?? (token.thumb ? openedReason(token.thumb) : undefined);
        const imgIndex = imageIndex.get(token) ?? 0;
        // The spoiler around it, uncovered to get here, is cover enough.
        const image = inSpoiler ? { ...imageRefOf(token), spoiler: false } : imageRefOf(token);
        // A spoilered PNG keeps its cover: the card preview would reveal its art.
        if (!image.spoiler && isCharacterCardCandidate(image.url, image.mime)) {
          return framed(key, "image", opened, (
            <ImageOrCharacterCard
              key={key}
              image={image}
              onOpen={() => setLightboxIndex(imgIndex)}
            />
          ));
        }
        return framed(key, "image", opened, (
          <InlineImage
            key={key}
            image={image}
            onOpen={() => setLightboxIndex(imgIndex)}
          />
        ));
      }
      case "image-gallery": {
        const held = token.urls
          .flatMap((u) => [heldReason(u.url), u.thumb ? heldReason(u.thumb) : undefined])
          .find((r) => r !== undefined);
        if (held !== undefined) {
          return <HeldMedia key={key} kind="image" count={token.urls.length} host={held || undefined} blocked={authorBlocked} onLoad={loadMedia} />;
        }
        const opened = token.urls
          .flatMap((u) => [openedReason(u.url), u.thumb ? openedReason(u.thumb) : undefined])
          .find((r) => r !== undefined);
        const galleryStartIndex = imageIndex.get(token) ?? 0;
        return framed(key, "image", opened, (
          <ImageGrid
            key={key}
            images={inSpoiler ? token.urls.map((image) => ({ ...image, spoiler: false })) : token.urls}
            onOpen={(idx) => setLightboxIndex(galleryStartIndex + idx)}
          />
        ), token.urls.length);
      }
      case "link-embed":
        if (inQuote || holdMedia) return inlineLink(key, token.url);
        return <LinkEmbed key={key} url={token.url} className="my-1.5" />;
      case "invite-embed":
        if (inQuote || holdMedia) return inlineLink(key, token.url);
        return <InviteEmbed key={key} url={token.url} className="my-1.5" />;
      case "gift-embed":
        if (inQuote || holdMedia) return inlineLink(key, token.url);
        return <GiftEmbed key={key} from={token.from} url={token.url} className="my-1.5" />;
      case "buzz-invite-embed":
        if (inQuote || holdMedia) return inlineLink(key, token.url);
        return <BuzzInviteEmbed key={key} url={token.url} className="my-1.5" />;
      case "group-invite-embed":
        if (disableNoteEmbeds || inQuote || holdMedia) return selfLink(key, token.url, nip29GroupPath(token.group));
        return <Nip29GroupInviteEmbed key={key} group={token.group} className="my-1.5" />;
      case "self-chat-embed":
        // Demoted in quotes and embedded cards (the preview renders ChatContent: recursion).
        if (disableNoteEmbeds || inQuote) return selfLink(key, token.url, token.path);
        return (
          <ChatRouteEmbed
            key={key}
            url={token.url}
            route={token.route}
            path={token.path}
            className="my-1.5"
          />
        );
      case "self-link":
        return selfLink(key, token.url, token.path);
      case "inline-link":
        return inlineLink(key, token.url);
      case "magnet-embed":
        if (disableNoteEmbeds || inQuote) {
          return (
            <a key={key} href={token.url} rel="noopener noreferrer" className="text-primary hover:underline break-all" onClick={(e) => e.stopPropagation()}>
              {token.url}
            </a>
          );
        }
        return <MagnetAttachment key={key} uri={token.url} />;
      case "magnet-link":
      case "nsite-link":
      case "payment-link":
        return (
          <a
            key={key}
            href={token.url}
            rel="noopener noreferrer"
            className="text-primary hover:underline break-all"
            onClick={(e) => e.stopPropagation()}
          >
            {token.url}
          </a>
        );
      case "media-embed": {
        if (inQuote) return inlineLink(key, token.url);
        const imeta = imetaMap.get(token.url);
        // Both the decrypted Blob and <source> refuse octet-stream.
        const ext = extOfUrl(token.url);
        const extMime = ext ? usableMime(mimeFromExt(ext)) : undefined;
        const mediaMime = usableMime(token.mime) ?? usableMime(imeta?.mime) ?? extMime;
        const mime = mediaMime ?? "";
        // Fall back to imeta for tokens from extension match.
        const encryption = token.encryption ?? imeta?.encryption;
        const fallbacks = token.fallbacks ?? imeta?.fallbacks;
        const isXdc = isWebxdcMime(mime)
          || /\.xdc([?#][^\s]*)?$/i.test(token.url);
        if (isXdc) {
          return <XdcAttachment key={key} url={token.url} imeta={imeta} messageId={event.id} hideIcon={holdMedia} />;
        }
        const isAudio = mime.startsWith("audio/") || AUDIO_EXT_URL_REGEX.test(token.url);
        if (isAudio) {
          const held = heldReason(token.url);
          if (held !== undefined) return <HeldMedia key={key} kind="audio" host={held || undefined} blocked={authorBlocked} onLoad={loadMedia} />;
          const waveform = imeta ? getImetaField(event.tags, token.url, "waveform") : undefined;
          const duration = imeta ? getImetaField(event.tags, token.url, "duration") : undefined;
          return framed(key, "audio", openedReason(token.url), (
            <AudioMessage
              key={key}
              src={token.url}
              mime={mediaMime}
              encryption={encryption}
              fallbacks={fallbacks}
              waveform={waveform}
              duration={duration}
              name={imeta?.name}
            />
          ));
        }
        // Undecodable containers (AVI, FLV, WMV) render as download cards.
        if (isUnplayableVideo(token.url, mime)) {
          return (
            <FileAttachment
              key={key}
              url={token.url}
              mime={mediaMime}
              name={imeta?.name ?? filenameFromUrl(token.url, mediaMime)}
              size={imeta?.size ? Number(imeta.size) : undefined}
              encryption={encryption}
              fallbacks={fallbacks}
            />
          );
        }
        const heldVideo = heldReason(token.url);
        if (heldVideo !== undefined) return <HeldMedia key={key} kind="video" host={heldVideo || undefined} blocked={authorBlocked} onLoad={loadMedia} />;
        return framed(key, "video", openedReason(token.url), (
          <VideoPlayer
            key={key}
            src={token.url}
            poster={imeta?.thumbnail}
            dim={imeta?.dim}
            blurhash={imeta?.blurhash}
            mime={mediaMime}
            encryption={encryption}
            fallbacks={fallbacks}
            // Tenor/Giphy-style .mp4 is really a GIF.
            gif={isGifLikeUrl(token.url)}
            spoiler={!inSpoiler && imeta?.spoiler}
            alt={imeta?.alt}
            name={imeta?.name}
          />
        ));
      }
      case "file-embed": {
        if (inQuote) return inlineLink(key, token.url);
        const thumbnail = token.thumbnail ? sanitizeUrl(token.thumbnail) : undefined;
        return (
          <FileAttachment
            key={key}
            url={token.url}
            mime={token.mime}
            name={token.name}
            size={token.size}
            encryption={token.encryption}
            fallbacks={token.fallbacks}
            torrentHeld={isTorrentAttachment(token.url, token.mime, token.name) && heldReason(token.url) !== undefined}
            thumbnail={thumbnail && heldReason(thumbnail) === undefined ? thumbnail : undefined}
          />
        );
      }
      case "nevent-embed": {
        if (disableNoteEmbeds || inQuote || holdMedia) {
          return <TruncatedNostrLink key={key} encode={() =>
            nip19.neventEncode({
              id: token.eventId,
              ...(token.author ? { author: token.author } : {}),
              ...(token.relays?.length ? { relays: token.relays } : {}),
            })}
          />;
        }
        return (
          <EmbeddedNote
            key={key}
            eventId={token.eventId}
            relays={token.relays}
            authorHint={token.author}
            sourceUrl={token.sourceUrl}
            fallbackAuthor={event.pubkey}
          />
        );
      }
      case "naddr-embed": {
        if (disableNoteEmbeds || inQuote || holdMedia) {
          return <TruncatedNostrLink key={key} encode={() => nip19.naddrEncode(token.addr)} />;
        }
        // The emoji-pack card is self-contained, so hide the raw URL.
        const hideUrl = token.addr.kind === 30030;
        return (
          <span key={key}>
            {token.url && !hideUrl && (
              <a
                href={token.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline break-all"
                onClick={(e) => e.stopPropagation()}
              >
                {token.url}
              </a>
            )}
            <EmbeddedNaddr addr={token.addr} relays={token.relays} inline={findPrivateItem(privateItems, token.addr)} />
          </span>
        );
      }
      case "mention":
      case "text-mention":
        return <NostrMention key={key} pubkey={token.pubkey} noAtPrefix={noMentionAtPrefix} />;
      case "nostr-link":
        return (
          <a
            key={key}
            href={dittoNip19Url(token.id)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline break-all"
            onClick={(e) => e.stopPropagation()}
          >
            {token.raw.slice(0, 16)}…
          </a>
        );
      case "hashtag": {
        const goToChannel = channelNav?.resolveChannelByName(token.tag) ?? null;
        if (goToChannel) {
          return (
            <button
              key={key}
              type="button"
              className="text-primary font-medium hover:underline"
              onClick={(e) => {
                e.stopPropagation();
                goToChannel();
              }}
            >
              {token.raw}
            </button>
          );
        }
        return (
          <a
            key={key}
            href={dittoHashtagUrl(token.tag)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary font-medium hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {token.raw}
          </a>
        );
      }
      case "relay-link":
        return (
          <Link
            key={key}
            to={`/s/${relayToRouteParam(token.url)}`}
            className="text-primary hover:underline break-all"
            onClick={(e) => e.stopPropagation()}
          >
            {token.url}
          </Link>
        );
      case "lightning-invoice":
        return <LightningInvoice key={key} invoice={token.invoice} />;
      case "cashu-token":
        return <CashuToken key={key} raw={token.raw} />;
    }
  };

  const body = (
    <div dir="auto" className={cn("whitespace-pre-wrap break-words overflow-hidden", className, clampClass, isEmojiOnly && (isSingleEmoji ? "text-5xl leading-normal" : "text-4xl leading-tight"))}>
      {renderTokens(groupedTokens, "")}
      {holdMedia && heldPreviewsOnly && <HeldPreviews onLoad={loadMedia} />}

      {lightboxIndex !== null && (
        <Lightbox
          media={allImages}
          currentIndex={lightboxIndex}
          onClose={closeLightbox}
          onNext={goNext}
          onPrev={goPrev}
        />
      )}
    </div>
  );

  // Top-level bodies only: nested embeds have their own clamp, and /me renders
  // inline. Gated on raw length, which is cheap.
  const collapsible = !disableNoteEmbeds && contentOverride === undefined
    && (contentOverride ?? event.content).length > COLLAPSE_CHAR_THRESHOLD;

  if (!collapsible) return body;

  return <CollapsibleContent>{body}</CollapsibleContent>;
}

/** Memoized: rows re-render for reasons unrelated to the body. */
export const ChatContent = memo(function ChatContent(props: ChatContentProps) {
  return (
    <ContentBoundary content={props.contentOverride ?? props.event.content}>
      <ChatContentInner {...props} />
    </ContentBoundary>
  );
});

/** Neighbouring images as one gallery, in spoilers too. */
function groupImages(tokens: ContentToken[]): ContentToken[] {
  const result: ContentToken[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === "spoiler") {
      result.push({ ...token, tokens: groupImages(token.tokens) });
      continue;
    }
    const run: ImageRef[] = [];
    for (let t = tokens[i + run.length]; t?.type === "image-embed"; t = tokens[i + run.length]) run.push(imageRefOf(t));
    result.push(run.length >= 2 ? { type: "image-gallery", urls: run } : token);
    i += Math.max(run.length - 1, 0);
  }
  return result;
}

/** Top-level tokens a held message replaces with a {@link HeldMedia} card. */
const HELD_CARD_TOKENS: ReadonlySet<ContentToken["type"]> = new Set(["image-embed", "image-gallery", "media-embed"]);
/** Top-level tokens a held message demotes to a plain link. */
const HELD_PREVIEW_TOKENS: ReadonlySet<ContentToken["type"]> = new Set([
  "link-embed",
  "invite-embed",
  "gift-embed",
  "buzz-invite-embed",
  "group-invite-embed",
  "nevent-embed",
  "naddr-embed",
]);

/**
 * Clamp with fade + "Read more" when the rendered height overflows (measured,
 * not the char heuristic).
 */
function CollapsibleContent({ children }: { children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(true);
  const innerRef = useRef<HTMLDivElement>(null);

  const measure = useCallback(() => {
    const el = innerRef.current;
    if (el) setOverflowing(el.scrollHeight > COLLAPSED_MAX_HEIGHT + 1);
  }, []);

  // Re-measure as images/previews resize the content.
  const measureRef = useCallback((el: HTMLDivElement | null) => {
    innerRef.current = el;
    if (el) requestAnimationFrame(measure);
  }, [measure]);

  return (
    <div className="relative">
      <div
        ref={measureRef}
        // Cut-off content fades out (`.fade-cut`).
        className={cn("overflow-hidden fade-cut", !expanded && "transition-[max-height] duration-200")}
        style={{ maxHeight: expanded ? undefined : COLLAPSED_MAX_HEIGHT }}
        data-fade-bottom={!expanded && overflowing ? "" : undefined}
        onLoad={measure}
      >
        {children}
      </div>
      {overflowing && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
          className="relative mt-1 text-xs touch:text-sm font-semibold text-primary hover:underline touch:py-1.5"
        >
          {expanded ? (
            <FormattedMessage id="chatContent.showLess" defaultMessage="Show less" />
          ) : (
            <FormattedMessage id="chatContent.readMore" defaultMessage="Read more" />
          )}
        </button>
      )}
    </div>
  );
}

/**
 * A `[text](url)` link, whose destination the sender hides: the full URL is a
 * tooltip on hover/focus, and touch (no hover) shows the host unless the text names it.
 */
function MdLink({ text, href }: { text: string; href: string }) {
  // A label naming another host never reaches here (splitMarkdownLinks keeps it literal).
  const host = displayHost(href);
  const touchHost = !text.toLowerCase().includes(host.toLowerCase());
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            data-copy-url={href}
            className="text-primary hover:underline break-words"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="font-medium">{text}</span>
            {touchHost && <span className="hidden text-muted-foreground touch:inline"> ({host})</span>}
          </a>
        </TooltipTrigger>
        <TooltipContent className="max-w-sm break-all text-xs">{href}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** In-app link label: the path with opaque segments shortened. Full URL in `title`. */
function selfLinkLabel(path: string): string {
  const [pathname] = path.split(/[?#]/);
  const shortened = pathname
    .split("/")
    .map((seg) => (seg.length > 16 ? `${seg.slice(0, 10)}…` : seg))
    .join("/");
  return shortened || path;
}

function extOfUrl(url: string): string | undefined {
  try {
    const path = new URL(url).pathname;
    const seg = path.split("/").pop() ?? "";
    const dot = seg.lastIndexOf(".");
    if (dot <= 0 || dot === seg.length - 1) return undefined;
    return seg.slice(dot + 1).toLowerCase();
  } catch {
    return undefined;
  }
}

function getImetaField(tags: string[][], url: string, field: string): string | undefined {
  for (const tag of tags) {
    if (tag[0] !== "imeta") continue;
    if (!tag.some((part) => part === `url ${url}`)) continue;
    for (const part of tag) {
      if (part.startsWith(`${field} `)) return part.slice(field.length + 1);
    }
  }
  return undefined;
}

const shareImageLabel = defineMessage({ id: "chatContent.shareImage", defaultMessage: "Share image" });

function saveFailed(): void {
  toast({
    title: t({ id: "chatContent.loadFailedTitle", defaultMessage: "Couldn't load this image" }),
    description: t({ id: "chatContent.loadFailedDescription", defaultMessage: "Please try again." }),
    variant: "destructive",
  });
}

/** Save from the resolved (decrypted) source, mirroring the lightbox's download. */
async function saveImage(src: string, image: ImageRef): Promise<void> {
  try {
    const result = await downloadUrl(src, { nameHint: image.url, name: image.name, mime: image.mime });
    toast(
      result.status === "downloaded"
        ? { title: t({ id: "chatContent.saved", defaultMessage: "Saved" }), description: savedDescription(result.location) }
        : {
            title: t({ id: "chatContent.openedInTab", defaultMessage: "Opened in a new tab" }),
            description: t({ id: "chatContent.openedInTabDescription", defaultMessage: "This image couldn't be saved directly, so it opened instead." }),
          },
    );
  } catch {
    toast({
      title: t({ id: "chatContent.downloadFailed", defaultMessage: "Download failed" }),
      description: t({ id: "chatContent.downloadFailedDescription", defaultMessage: "Could not save this image. Please try again." }),
      variant: "destructive",
    });
  }
}

/** Share the file, never the URL. */
async function shareImage(src: string, image: ImageRef): Promise<void> {
  const shared = await shareFile(src, {
    nameHint: image.url,
    name: image.name,
    mime: image.mime,
    dialogTitle: t(shareImageLabel),
  });
  if (!shared) {
    toast({
      title: t({ id: "chatContent.shareFailed", defaultMessage: "Couldn't share this image" }),
      description: t({ id: "chatContent.shareFailedDescription", defaultMessage: "Try downloading it instead." }),
      variant: "destructive",
    });
  }
}

async function copyImage(src: string): Promise<void> {
  try {
    await writeClipboardImage(src);
    toast({ title: t(common.copied), description: t({ id: "chatContent.copiedImage", defaultMessage: "The image is on your clipboard." }) });
  } catch {
    toast({
      title: t({ id: "chatContent.copyFailed", defaultMessage: "Couldn't copy this image" }),
      description: t({ id: "chatContent.copyFailedDescription", defaultMessage: "Try saving or sharing it instead." }),
      variant: "destructive",
    });
  }
}

/**
 * Tap opens the lightbox; long-press/right-click opens the MESSAGE menu with
 * this image's actions prepended (via {@link useChatImageMenu}). Save/share
 * need the resolved source.
 */
function useImageMenu(
  image: ImageRef,
  getSrc: (() => Promise<string>) | null,
  onOpen: () => void,
  /** What a plain tap does, when it isn't "Open image". */
  onActivate: () => void = onOpen,
) {
  const menu = useChatImageMenu();
  const intl = useIntl();

  const actions = useMemo<MessageActionItem[]>(() => {
    const list: MessageActionItem[] = [
      { id: "img-open", label: intl.formatMessage({ id: "chatContent.openImage", defaultMessage: "Open image" }), icon: Expand, onSelect: onOpen },
    ];
    if (getSrc) {
      list.push({
        id: "img-save",
        label: intl.formatMessage({ id: "chatContent.saveImage", defaultMessage: "Save image" }),
        icon: Download,
        onSelect: () => void getSrc().then((src) => saveImage(src, image), () => saveFailed()),
      });
      if (canShareFiles()) {
        list.push({
          id: "img-share",
          label: intl.formatMessage(shareImageLabel),
          icon: Share2,
          onSelect: () => void getSrc().then((src) => shareImage(src, image), () => saveFailed()),
        });
      }
      if (canCopyImages()) {
        list.push({
          id: "img-copy",
          label: intl.formatMessage({ id: "chatContent.copyImage", defaultMessage: "Copy image" }),
          icon: Copy,
          onSelect: () => void getSrc().then(copyImage, () => saveFailed()),
        });
      }
    }
    return list;
  }, [image, getSrc, onOpen, intl]);

  // Touch only; the <button> IS the long-press target.
  const longPress = useLongPress(
    menu?.isTouch ? () => menu.openSheet(actions) : undefined,
    { allowInteractive: true },
  );

  return {
    onPointerDown: longPress.onPointerDown,
    onPointerMove: longPress.onPointerMove,
    onPointerUp: longPress.onPointerUp,
    onPointerCancel: longPress.onPointerCancel,
    // Native drag cancels the pointer stream mid-hold.
    onDragStart: (e: React.DragEvent) => e.preventDefault(),
    onClick: (e: React.MouseEvent) => {
      // Swallow the click after a long-press so the lightbox doesn't open.
      longPress.onClick(e);
      if (e.defaultPrevented) return;
      e.stopPropagation();
      onActivate();
    },
    onContextMenu: (e: React.MouseEvent) => {
      longPress.onContextMenu(e);
      if (menu?.isTouch) {
        // Suppress the platform's image callout.
        e.preventDefault();
      } else if (menu) {
        // Desktop: stage actions and let the event bubble to the row's context menu.
        menu.stage(actions);
      }
    },
  };
}

/**
 * The full image on demand, for save/share/copy while a cell shows its
 * preview: routed through the media policy, and decrypted when encrypted.
 */
function useFullImageSrc(image: ImageRef, enabled: boolean): (() => Promise<string>) | null {
  const { sources } = useRoutedCandidates(enabled ? image.url : undefined, image.fallbacks);
  const { url, mime, encryption } = image;
  const encKey = encryption?.algorithm ? `${encryption.key}\n${encryption.nonce}` : "";
  return useMemo(() => {
    if (!enabled || sources.length === 0) return null;
    const enc = encKey && encryption ? encryption : undefined;
    return async () => {
      const primed = peekPrimedAttachment(url, enc);
      if (primed) return primed;
      if (!enc) return sources[0];
      return decryptAttachmentToObjectURL(sources[0], enc, mime, { alternates: sources.slice(1) });
    };
    // `encryption` is keyed by its fields (a fresh object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, sources, url, mime, encKey]);
}

/**
 * What an inline cell loads: the sender's preview when the image has one, so a
 * chat downloads the full image only in the lightbox. A preview that fails to
 * load falls back to the image. Not for Buzz blobs (their fetch is signed).
 */
function useShownImage(image: ImageRef) {
  const [previewFailed, setPreviewFailed] = useState(false);
  const preview = image.thumb !== undefined && !previewFailed && !isBuzzMediaUrl(image.url);
  const shown: ImageRef = preview ? { ...image, url: image.thumb!, fallbacks: undefined } : image;
  const media = useMediaWithFallback(shown);
  useEffect(() => {
    if (preview && media.failed) setPreviewFailed(true);
  }, [preview, media.failed]);
  const full = useFullImageSrc(image, preview);
  const readySrc = media.resolved.status === "ready" ? media.resolved.src : null;
  const own = useMemo(() => (readySrc ? () => Promise.resolve(readySrc) : null), [readySrc]);
  return { ...media, failed: media.failed && !preview, getSrc: preview ? full : own };
}

/** Covered by a spoiler: no menu handlers and out of tab order; reachable only via reveal. */
const COVERED_IMAGE_PROPS = { tabIndex: -1 } as const;

/** Starts a sniff a little before the image scrolls in, like the browser's own lazy load. */
const CARD_SNIFF_MARGIN = "600px";

/**
 * An image that may secretly be a character card (the PNG `tEXt` payload).
 * The sniff reads the full file, so it waits until the image nears the
 * viewport. A found card frames the art with a footer, and a tap anywhere
 * opens the card; the lightbox stays reachable from the image menu and the
 * card dialog's art.
 */
function ImageOrCharacterCard({ image, onOpen }: { image: ImageRef; onOpen: () => void }) {
  // Buzz blobs need a signed GET the sniffer doesn't do; those stay plain images.
  const sniffable = !isBuzzMediaUrl(image.url);
  const boxRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!sniffable || near) return;
    const el = boxRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: CARD_SNIFF_MARGIN },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [sniffable, near]);
  const { sources } = useRoutedCandidates(sniffable && near ? image.url : undefined, image.fallbacks);
  const [card, setCard] = useState<CharaCard | null>(null);
  const { url, mime, encryption, fallbacks } = image;
  useEffect(() => {
    if (sources.length === 0) return;
    let cancelled = false;
    void sniffCharacterCard({ url, mime, encryption, fallbacks }, sources).then((found) => {
      if (!cancelled && found) setCard(found);
    });
    return () => {
      cancelled = true;
    };
  }, [url, mime, encryption, fallbacks, sources]);
  const [cardOpen, setCardOpen] = useState(false);
  const openCard = useCallback(() => setCardOpen(true), []);
  // One tree either way, so the loaded image isn't remounted when the card lands.
  return (
    <div
      ref={boxRef}
      className={cn(
        "w-fit max-w-full",
        card && "my-1.5 overflow-hidden clip-hairline-lg [--fill:var(--secondary)/0.3] [--fill-hover:var(--secondary)/0.5]",
      )}
    >
      <InlineImage
        image={image}
        onOpen={onOpen}
        onActivate={card ? openCard : undefined}
        className={card ? "my-0 rounded-none [&_*]:!rounded-none" : undefined}
      />
      {card && (
        // Zero intrinsic width: the art sets the card's width, the footer truncates to it.
        <div className="w-0 min-w-full">
          <CharacterCardEmbed card={card} image={image} open={cardOpen} onOpenChange={setCardOpen} />
        </div>
      )}
    </div>
  );
}

function InlineImage({
  image,
  onOpen,
  onActivate,
  className,
}: {
  image: ImageRef;
  onOpen: () => void;
  onActivate?: () => void;
  className?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const [revealed, setRevealed] = useState(false);
  // A size measured by any earlier load, then this one's: the timeline's resize
  // anchoring keeps the reader's place when the box takes the image's shape.
  const [knownDim, setKnownDim] = useState(() => seenImageDim(image.url));
  const { resolved, onError, failed, fallbackProps, getSrc } = useShownImage(image);
  const menu = useImageMenu(image, getSrc, onOpen, onActivate);
  const covered = image.spoiler && !revealed;

  // Block-level: the tokenizer stripped the surrounding newlines expecting a block.
  if (failed) {
    return <MediaFallback {...fallbackProps} kind="image" />;
  }

  // A known `dim` reserves the exact final box; without one the image is fitted
  // inside a fixed box until it loads and its own size is known. Widths are
  // explicit: a button (and the card wrapper) shrink-to-fit, so a percentage
  // width would collapse to the not-yet-loaded content, 0×0.
  const box = fitImageBox(image.dim ?? knownDim) ?? UNSIZED_IMAGE_BOX;
  const fitted = box === UNSIZED_IMAGE_BOX;

  return (
    <button
      type="button"
      className={cn(
        "block max-w-full my-1.5 rounded overflow-hidden cursor-pointer select-none [-webkit-user-select:none] [-webkit-touch-callout:none] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        className,
      )}
      style={{ width: box.maxWidth }}
      {...(covered ? COVERED_IMAGE_PROPS : menu)}
    >
      <div
        className={cn(
          "relative w-full rounded overflow-hidden",
          !loaded && !image.blurhash && "bg-muted",
        )}
        style={{ aspectRatio: box.aspectRatio }}
      >
        {!loaded && image.blurhash && (
          <BlurhashCanvas hash={image.blurhash} className="absolute inset-0" />
        )}
        {covered && <MediaSpoilerCover onReveal={() => setRevealed(true)} />}
        {resolved.status === "ready" && (
          <MotionImg
            src={resolved.src}
            alt={covered ? "" : (image.alt ?? "")}
            title={covered ? undefined : image.alt}
            aria-hidden={covered || undefined}
            // Native drag/callout would cancel the long-press.
            draggable={false}
            className={cn(
              "block rounded hover:opacity-90 transition-opacity [-webkit-user-drag:none]",
              // Fitted, not cropped: an unsized image's real shape is unknown.
              fitted ? "w-full h-full object-contain object-left" : "w-full h-full object-cover",
              box.cropped && "object-top",
              covered && SPOILER_MEDIA_CLASS,
            )}
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              setLoaded(true);
              captureLoadedMedia(resolved.src);
              const { naturalWidth, naturalHeight } = e.currentTarget;
              rememberImageDim(image.url, naturalWidth, naturalHeight);
              if (fitted && naturalWidth && naturalHeight) setKnownDim(`${naturalWidth}x${naturalHeight}`);
            }}
            onError={onError}
          />
        )}
        {box.cropped && loaded && !covered && <CroppedEdge />}
      </div>
    </button>
  );
}

/** Marks the cut bottom of a cropped tall image: a fade and a chevron toward the rest. */
function CroppedEdge() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 flex h-16 items-end justify-end p-1.5 bg-gradient-to-t from-black/60 to-transparent"
    >
      <span className="flex size-6 items-center justify-center rounded-full bg-black/60 text-white">
        <ChevronsDown className="size-4" />
      </span>
    </div>
  );
}

function ImageGrid({ images, onOpen }: { images: ImageRef[]; onOpen: (index: number) => void }) {
  const visible = images.slice(0, 4);
  const extra = images.length - visible.length;

  return (
    <div className="grid grid-cols-2 gap-1 my-1.5 max-w-sm">
      {visible.map((image, i) => (
        <GridImage
          key={i}
          image={image}
          onOpen={() => onOpen(i)}
          overflow={i === visible.length - 1 && extra > 0 ? extra : undefined}
        />
      ))}
    </div>
  );
}

/** Owns its `<button>` so {@link useImageMenu} has this cell's resolved source. */
function GridImage({
  image,
  onOpen,
  overflow,
}: {
  image: ImageRef;
  onOpen: () => void;
  overflow?: number;
}) {
  const [loaded, setLoaded] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const { resolved, onError, failed, fallbackProps, getSrc } = useShownImage(image);
  const menu = useImageMenu(image, getSrc, onOpen);
  const covered = image.spoiler && !revealed;

  return (
    <button
      type="button"
      className="relative aspect-square rounded overflow-hidden bg-muted cursor-pointer select-none [-webkit-user-select:none] [-webkit-touch-callout:none] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      {...(covered ? COVERED_IMAGE_PROPS : menu)}
    >
      {failed ? (
        <MediaFallback {...fallbackProps} compact />
      ) : (
        <>
          {!loaded && image.blurhash && (
            <BlurhashCanvas hash={image.blurhash} className="absolute inset-0" />
          )}
          {resolved.status === "ready" && (
            <MotionImg
              src={resolved.src}
              alt={covered ? "" : (image.alt ?? "")}
              title={covered ? undefined : image.alt}
              aria-hidden={covered || undefined}
              // See InlineImage: native drag/callout would eat the long-press.
              draggable={false}
              loading="lazy"
              decoding="async"
              onLoad={() => {
                setLoaded(true);
                captureLoadedMedia(resolved.src);
              }}
              onError={onError}
              className={cn(
                "absolute inset-0 w-full h-full object-cover hover:opacity-90 transition-opacity [-webkit-user-drag:none]",
                covered && SPOILER_MEDIA_CLASS,
              )}
            />
          )}
        </>
      )}
      {covered && <MediaSpoilerCover compact onReveal={() => setRevealed(true)} />}
      {overflow !== undefined && (
        <span className="absolute inset-0 bg-black/60 flex items-center justify-center text-white text-lg font-semibold">
          +{overflow}
        </span>
      )}
    </button>
  );
}

interface ImageBox {
  aspectRatio: string;
  maxWidth: number;
  /** The image runs past the box's bottom; the box shows its top. */
  cropped?: boolean;
}

/** The fixed box for an image with no `dim` (and none remembered): 4:3 at max-w-xs. */
const UNSIZED_IMAGE_BOX: ImageBox = { aspectRatio: "4 / 3", maxWidth: 320 };

/**
 * Fit a NIP-94 `dim` into the inline caps (max-w-sm × max-h-80) without
 * upscaling: an `aspect-ratio` plus capped `maxWidth`, so portrait images
 * don't resize on load. Undefined for missing/malformed `dim`.
 */
function fitImageBox(dim: string | undefined): ImageBox | undefined {
  if (!dim) return undefined;
  const [w, h] = dim.split("x").map(Number);
  if (!w || !h || Number.isNaN(w) || Number.isNaN(h)) return undefined;
  const MAX_W = 384; // max-w-sm
  const MAX_H = 320; // max-h-80
  // A tall image isn't narrowed below 160 px (or its own width) to fit MAX_H:
  // past that it shows its top, cut at MAX_H. The caps alone decide, so an
  // image that fits them is shown whole whatever its shape.
  const minW = Math.min(w, 160);
  if (w * MAX_H < minW * h) return { aspectRatio: `${minW} / ${MAX_H}`, maxWidth: minW, cropped: true };
  const scale = Math.min(1, MAX_W / w, MAX_H / h);
  return { aspectRatio: `${w} / ${h}`, maxWidth: Math.round(w * scale) };
}

const NO_MENTION_TAGS: string[][] = [];

function NostrMention({ pubkey, noAtPrefix = false }: { pubkey: string; noAtPrefix?: boolean }) {
  const author = useAuthor(pubkey);
  const scopedName = useScopedDisplayName(pubkey, author.data?.metadata);
  const hasRealName = !!(author.data?.metadata?.name || author.data?.metadata?.display_name)
    || scopedName !== getDisplayName(author.data?.metadata, pubkey);
  const displayName = scopedName;

  return (
    <ProfilePreviewCard pubkey={pubkey}>
      <button
        type="button"
        className={cn(
          "font-medium hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded",
          hasRealName ? "text-primary" : "text-muted-foreground",
        )}
        title={pubkey}
        onClick={(e) => e.stopPropagation()}
      >
        {noAtPrefix ? "" : "@"}
        {/* A mention is part of the sentence, so it reads as a link, not a byline. */}
        <DisplayName pubkey={pubkey} name={displayName} tags={author.data?.event?.tags ?? NO_MENTION_TAGS} ultra={false} />
      </button>
    </ProfilePreviewCard>
  );
}

function TruncatedNostrLink({ encode }: { encode: () => string }) {
  const id = useMemo(() => {
    try {
      return encode();
    } catch {
      return null;
    }
  }, [encode]);

  if (!id) return null;

  return (
    <a
      href={dittoNip19Url(id)}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary hover:underline break-all"
      onClick={(e) => e.stopPropagation()}
    >
      {id.slice(0, 16)}…
    </a>
  );
}

function LightningInvoice({ invoice }: { invoice: string }) {
  const [copied, setCopied] = useState(false);
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState(false);
  // Two-tap pay (arm, then confirm with amount shown), auto-disarming. Amountless
  // invoices are never one-tap payable.
  const [armed, setArmed] = useState(false);
  const disarmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(disarmTimer.current), []);
  const { activeConnection, payWithNWC, webln } = useWallet();
  const { toast } = useToast();
  const intl = useIntl();
  const amountSats = useMemo(() => bolt11AmountSats(invoice), [invoice]);
  const canPay = Boolean(activeConnection || webln) && amountSats !== null;

  const handlePay = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (paying || paid) return;
    if (!armed) {
      setArmed(true);
      clearTimeout(disarmTimer.current);
      disarmTimer.current = setTimeout(() => setArmed(false), 4000);
      return;
    }
    clearTimeout(disarmTimer.current);
    setArmed(false);
    setPaying(true);
    try {
      if (activeConnection) {
        await payWithNWC(invoice);
      } else {
        await webln!.enable();
        await webln!.sendPayment(invoice);
      }
      setPaid(true);
      toast({ title: t({ id: "chatContent.invoicePaid", defaultMessage: "Invoice paid" }) });
    } catch (err) {
      toast({
        title: t({ id: "chatContent.paymentFailed", defaultMessage: "Payment failed" }),
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setPaying(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-1 max-w-full my-1">
      <button
        type="button"
        className="inline-flex items-center gap-1.5 min-w-0 px-2.5 py-1 touch:px-3.5 touch:py-2 touch:min-h-11 clip-corner-lg bg-amber-500/15 text-amber-500 text-xs hover:bg-amber-500/25 transition-colors"
        onClick={(e) => {
          e.stopPropagation();
          writeClipboardText(invoice).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }, () => undefined);
        }}
        title={intl.formatMessage({ id: "chatContent.copyInvoice", defaultMessage: "Copy lightning invoice" })}
      >
        <span aria-hidden>⚡</span>
        <span className="truncate font-mono">
          {amountSats !== null
            ? intl.formatMessage({ id: "chatContent.sats", defaultMessage: "{amount} sats" }, { amount: formatSats(amountSats) })
            : invoice.slice(0, 24) + "…"}
        </span>
        <span className="shrink-0">{copied ? intl.formatMessage(common.copied) : intl.formatMessage(common.copy)}</span>
      </button>
      {canPay && (
        <button
          type="button"
          className={cn(
            "shrink-0 px-2.5 py-1 touch:px-3.5 touch:py-2 touch:min-h-11 clip-corner-lg text-xs font-medium transition-colors disabled:opacity-60",
            armed
              ? "bg-amber-500 text-amber-950 hover:bg-amber-400"
              : "bg-amber-500/25 text-amber-500 hover:bg-amber-500/35",
          )}
          onClick={handlePay}
          disabled={paying || paid}
          title={intl.formatMessage({ id: "chatContent.payWithWallet", defaultMessage: "Pay with your connected wallet" })}
        >
          {paid
            ? intl.formatMessage({ id: "chatContent.paid", defaultMessage: "Paid ✓" })
            : paying
              ? intl.formatMessage({ id: "chatContent.paying", defaultMessage: "Paying…" })
              : armed
                ? intl.formatMessage({ id: "chatContent.confirmPay", defaultMessage: "Confirm {amount} sats?" }, { amount: formatSats(amountSats!) })
                : intl.formatMessage({ id: "chatContent.pay", defaultMessage: "Pay" })}
        </button>
      )}
    </span>
  );
}
