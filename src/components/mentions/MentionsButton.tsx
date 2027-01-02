import { AtSign, CheckCheck, CircleDot } from "lucide-react";
import { TimeAgo } from "@/components/TimeAgo";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useChannels, useControlFold } from "@/concord/hooks/useControlPlane";
import { useCommunity, useLiveCommunities } from "@/concord/hooks/useCommunityList";
import { useConcordMentions } from "@/concord/hooks/useConcordMentions";
import type { CommunityListEntry } from "@/concord/lib/communityList";
import { ReplyPreview } from "@/components/chat/ChatMessage";
import { DisplayName } from "@/components/DisplayName";
import { UserAvatar } from "@/components/UserAvatar";
import { MountWhenOpened } from "@/components/MountWhenOpened";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { PillTabs, type PillTab } from "@/components/ui/pill-tabs";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAuthor } from "@/hooks/useAuthor";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useNip29Servers } from "@/hooks/useNip29Servers";
import { concordMentionReadKey, useLastRead, useReadStateActions } from "@/hooks/useReadState";
import { useRelayGroups } from "@/hooks/useRelayGroups";
import { useRelayInbox } from "@/hooks/useRelayInbox";
import { useRelayInfo } from "@/hooks/useRelayInfo";
import { useRelayUnread } from "@/hooks/useRelayUnread";
import { FormattedMessage, defineMessages, useIntl } from "@/i18n";
import { nip29ReadKeyOf } from "@/lib/nip29Read";
import { nip29ThreadRootOf } from "@/lib/nip29Threads";
import { chatRoute } from "@/lib/routes";
import { cn } from "@/lib/utils";

interface MentionItem {
  id: string;
  createdAt: number;
  unread: boolean;
  readKey: string;
  route: string;
  author: string;
  /** The message text, rendered like a reply preview (mentions as `@name`). */
  content: string;
  source: string;
}

type SourceReporter = (source: string, items: MentionItem[] | null) => void;
type MentionFlagReporter = (key: string, mention: boolean) => void;

const messages = defineMessages({
  title: { id: "mentions.title", defaultMessage: "Mentions" },
  all: { id: "notificationsPage.filter.all", defaultMessage: "All" },
  unread: { id: "notificationsPage.unread", defaultMessage: "Unread" },
  mentionedYou: { id: "notificationsPage.mentionedYou", defaultMessage: "Mentioned you" },
  unreadMentions: { id: "mentions.unreadLabel", defaultMessage: "Mentions, some unread" },
});

function relayName(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function focusedRoute(
  base: { kind: "nip29"; relayUrl: string; groupId: string } |
    { kind: "concord"; communityId: string; channelId: string },
  event: { id: string; kind: number; tags: string[][] },
): string {
  const threadRoot = base.kind === "nip29"
    ? nip29ThreadRootOf(event)
    : event.tags.find(([name, value]) => name === "E" && value)?.[1];
  return chatRoute({ ...base, messageId: event.id, ...(threadRoot ? { threadRoot } : {}) });
}

/** Whether one NIP-29 server holds an unread mention, for the button's mark. */
const ServerMentionProbe = memo(function ServerMentionProbe({
  url,
  onChange,
}: {
  url: string;
  onChange: MentionFlagReporter;
}) {
  const { data: groups } = useRelayGroups(url);
  const groupIds = useMemo(() => (groups ?? []).map((group) => group.id), [groups]);
  const { anyMention } = useRelayUnread(url, groupIds);
  const key = `nip29:${url}`;
  useEffect(() => onChange(key, anyMention), [key, anyMention, onChange]);
  useEffect(() => () => onChange(key, false), [key, onChange]);
  return null;
});

/** Whether one Concord community holds an unread mention, by its Mentions read stamp. */
const ConcordMentionProbe = memo(function ConcordMentionProbe({
  communityId,
  onChange,
}: {
  communityId: string;
  onChange: MentionFlagReporter;
}) {
  const community = useCommunity(communityId);
  const channels = useChannels(community, false);
  const { hasNew } = useConcordMentions(community, channels);
  const key = `concord:${communityId}`;
  useEffect(() => onChange(key, hasNew), [key, hasNew, onChange]);
  useEffect(() => () => onChange(key, false), [key, onChange]);
  return null;
});

/** Report one NIP-29 server's locally-known mentions into the list. */
function RelayMentionSource({ relayUrl, report }: { relayUrl: string; report: SourceReporter }) {
  const { data: groups } = useRelayGroups(relayUrl);
  const { data: info } = useRelayInfo(relayUrl);
  const groupIds = useMemo(() => (groups ?? []).map((group) => group.id), [groups]);
  const nameById = useMemo(
    () => new Map((groups ?? []).map((group) => [group.id, group.name])),
    [groups],
  );
  const { items } = useRelayInbox(relayUrl, groupIds);
  const sourceName = info?.name || relayName(relayUrl);

  const reported = useMemo<MentionItem[]>(
    () => items.map(({ event, groupId, unread }) => ({
      id: `nip29:${event.id}`,
      createdAt: event.created_at,
      unread,
      readKey: nip29ReadKeyOf(relayUrl, groupId, event),
      route: focusedRoute({ kind: "nip29", relayUrl, groupId }, event),
      author: event.pubkey,
      content: event.content,
      source: `${sourceName} · #${nameById.get(groupId) ?? groupId}`,
    })),
    [items, relayUrl, sourceName, nameById],
  );

  useEffect(() => {
    const source = `nip29:${relayUrl}`;
    report(source, reported);
    return () => report(source, null);
  }, [relayUrl, reported, report]);
  return null;
}

/** Report one Concord community's decrypted mention index into the list. */
function ConcordMentionSource({
  entry,
  report,
}: {
  entry: CommunityListEntry;
  report: SourceReporter;
}) {
  const community = useCommunity(entry.community_id);
  const { data: folded } = useControlFold(community, false);
  const channels = useChannels(community, false);
  const { mentions } = useConcordMentions(community, channels);
  const nameById = useMemo(
    () => new Map(channels.map((channel) => [channel.idHex, channel.name])),
    [channels],
  );
  const readKey = community ? concordMentionReadKey(community.idHex) : undefined;
  const readAt = useLastRead(readKey);
  const communityName = folded?.metadata?.name || entry.current.name;
  const intl = useIntl();

  const reported = useMemo<MentionItem[]>(() => {
    if (!readKey) return [];
    return mentions.flatMap((message) => {
      const channelId = message.tags.find(([name, value]) => name === "channel" && value)?.[1];
      if (!channelId) return [];
      return [{
        id: `concord:${message.id}`,
        createdAt: message.created_at,
        unread: message.created_at > readAt,
        readKey,
        route: focusedRoute(
          { kind: "concord", communityId: entry.community_id, channelId },
          message,
        ),
        author: message.pubkey,
        content: message.content,
        source: `${communityName} · #${nameById.get(channelId) ?? intl.formatMessage({
          id: "notificationsPage.unknownChannel",
          defaultMessage: "unknown channel",
        })}`,
      }];
    });
  }, [mentions, readKey, readAt, entry.community_id, communityName, nameById, intl]);

  useEffect(() => {
    const source = `concord:${entry.community_id}`;
    report(source, reported);
    return () => report(source, null);
  }, [entry.community_id, reported, report]);
  return null;
}

function MentionRow({ item, onOpen }: { item: MentionItem; onOpen: (item: MentionItem) => void }) {
  const intl = useIntl();
  const author = useAuthor(item.author);
  const metadata = author.data?.metadata;
  const authorName = metadata?.display_name || metadata?.name
    || intl.formatMessage({ id: "notificationsPage.anonymous", defaultMessage: "Anonymous" });

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className={cn(
        "group flex w-full items-start gap-3 px-3 py-2.5 touch:py-3 text-left transition-colors clip-corner-lg",
        item.unread ? "bg-primary/[0.07] hover:bg-primary/[0.11]" : "hover:bg-foreground/5",
      )}
    >
      <UserAvatar pubkey={item.author} metadata={metadata} imeta={author.data?.imeta?.picture} name={authorName} className="size-9 shrink-0" fallbackClassName="text-sm" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-name font-semibold">
            <DisplayName pubkey={item.author} name={authorName} />
          </span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
            <TimeAgo timestamp={item.createdAt} />
          </span>
        </div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.source}</p>
        <p className={cn("mt-1 line-clamp-2 break-words text-sm", !item.unread && "text-muted-foreground")}>
          {item.content.trim()
            ? <ReplyPreview content={item.content} />
            : intl.formatMessage(messages.mentionedYou)}
        </p>
      </div>
      {item.unread && (
        <span className="mt-2 size-2 shrink-0 rounded-full bg-primary" aria-label={intl.formatMessage(messages.unread)} />
      )}
    </button>
  );
}

/**
 * Cross-community mentions, newest first. Mounted only while open: each source
 * reads its server's or community's mention index. Rows reuse the mention read
 * keys, so the community badges clear with them.
 */
function MentionsList({ onNavigate }: { onNavigate: () => void }) {
  const intl = useIntl();
  const navigate = useNavigate();
  const { markRead } = useReadStateActions();
  const servers = useNip29Servers();
  const communities = useLiveCommunities();
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [sources, setSources] = useState<Record<string, MentionItem[]>>({});
  const filters = useMemo<PillTab<"all" | "unread">[]>(() => [
    { id: "all", label: intl.formatMessage(messages.all), icon: AtSign },
    { id: "unread", label: intl.formatMessage(messages.unread), icon: CircleDot },
  ], [intl]);

  const report = useCallback<SourceReporter>((source, items) => {
    setSources((current) => {
      if (items === null) {
        if (!(source in current)) return current;
        const next = { ...current };
        delete next[source];
        return next;
      }
      if (current[source] === items) return current;
      return { ...current, [source]: items };
    });
  }, []);

  const activity = useMemo<MentionItem[]>(
    () => Object.values(sources).flat()
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .slice(0, 300),
    [sources],
  );

  const unreadCount = activity.reduce((count, item) => count + Number(item.unread), 0);
  const visible = filter === "unread" ? activity.filter((item) => item.unread) : activity;

  const openItem = (item: MentionItem) => {
    markRead(item.readKey, item.createdAt);
    onNavigate();
    navigate(item.route);
  };
  const markAllRead = () => {
    for (const item of activity) {
      if (item.unread) markRead(item.readKey, item.createdAt);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {servers.map((relayUrl) => (
        <RelayMentionSource key={relayUrl} relayUrl={relayUrl} report={report} />
      ))}
      {communities.map((entry) => (
        <ConcordMentionSource key={entry.community_id} entry={entry} report={report} />
      ))}

      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <h2 className="min-w-0 truncate font-semibold">
          <FormattedMessage {...messages.title} />
        </h2>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto gap-1.5 text-muted-foreground"
          disabled={unreadCount === 0}
          onClick={markAllRead}
        >
          <CheckCheck className="size-4" />
          <FormattedMessage id="notificationsPage.markAllRead" defaultMessage="Mark all read" />
        </Button>
      </div>

      <div className="shrink-0 px-2">
        <PillTabs<"all" | "unread"> tabs={filters} value={filter} onChange={setFilter} />
      </div>

      <div className="mt-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[var(--safe-area-pad-bottom,0.5rem)]">
        {visible.length > 0 ? (
          <div className="space-y-1 pb-2">
            {visible.map((item) => <MentionRow key={item.id} item={item} onOpen={openItem} />)}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center text-muted-foreground">
            <AtSign className="size-10 opacity-40" />
            <p className="max-w-sm text-sm">
              {filter === "unread"
                ? <FormattedMessage id="notificationsPage.allCaughtUp" defaultMessage="You're all caught up." />
                : <FormattedMessage id="mentions.empty" defaultMessage="No mentions yet." />}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The account pill's `@`: lit while any server or community holds an unread
 * mention, and opening the mentions list (a popover, a bottom sheet on phones).
 */
export function MentionsButton({ className }: { className?: string }) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const servers = useNip29Servers();
  const communities = useLiveCommunities();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const reportFlag = useCallback<MentionFlagReporter>((key, mention) => {
    setFlags((current) => (current[key] === mention ? current : { ...current, [key]: mention }));
  }, []);
  const hasUnread = Object.values(flags).some(Boolean);

  if (!user) return null;

  const label = intl.formatMessage(hasUnread ? messages.unreadMentions : messages.title);
  const trigger = (
    <button
      type="button"
      aria-label={label}
      aria-expanded={open}
      onClick={isMobile ? () => setOpen((v) => !v) : undefined}
      className={cn(
        "relative flex shrink-0 items-center justify-center size-12 clip-panel clip-panel-avatars transition-colors",
        hasUnread
          ? "bg-primary text-primary-foreground hover:bg-primary/90"
          : "bg-accent/50 text-muted-foreground hover:bg-accent hover:text-foreground",
        open && !hasUnread && "bg-accent text-foreground",
        className,
      )}
    >
      <AtSign className="size-5" />
    </button>
  );

  return (
    <>
      {servers.map((url) => (
        <ServerMentionProbe key={url} url={url} onChange={reportFlag} />
      ))}
      {communities.map((entry) => (
        <ConcordMentionProbe key={entry.community_id} communityId={entry.community_id} onChange={reportFlag} />
      ))}
      {isMobile ? (
        <>
          {trigger}
          {/* A closed vaul root still renders with every probe report. */}
          <MountWhenOpened open={open}>
            <Drawer open={open} onOpenChange={setOpen}>
              <DrawerContent className="h-[80dvh]">
                <DrawerTitle className="sr-only"><FormattedMessage {...messages.title} /></DrawerTitle>
                {open && <MentionsList onNavigate={close} />}
              </DrawerContent>
            </Drawer>
          </MountWhenOpened>
        </>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent><FormattedMessage {...messages.title} /></TooltipContent>
          </Tooltip>
          <PopoverContent
            side="top"
            align="start"
            sideOffset={8}
            className="flex h-[min(34rem,var(--radix-popover-content-available-height))] w-[26rem] max-w-[calc(100vw-2rem)] flex-col p-0 pt-1 [--vessel-fill:hsl(var(--chrome))]"
          >
            {open && <MentionsList onNavigate={close} />}
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
