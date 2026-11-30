import { useNostr } from "@nostrify/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, Eye, Hash, Lock, MessagesSquare } from "lucide-react";
import { memo, useMemo, useState } from "react";

import { ChatContent } from "@/components/chat/ChatContent";
import { DisplayName } from "@/components/DisplayName";
import { UserAvatar } from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CommunityAvatar } from "@/concord/components/CommunityAvatar";
import { bundleToEntry } from "@/concord/hooks/useCommunityActions";
import { openedToChatMsg } from "@/concord/hooks/useTransport";
import type { ChatMsg } from "@/components/chat/transport";
import { channelsView } from "@/concord/lib/community";
import { rehydrateCommunity } from "@/concord/lib/communityList";
import { readPreviewChannel } from "@/concord/lib/communityPreview";
import { foldBundleControl } from "@/concord/lib/discoverControlPeek";
import type { InviteBundle } from "@/concord/lib/invite";
import { useAuthor } from "@/hooks/useAuthor";
import { FormattedMessage, useIntl } from "@/i18n";
import { getDisplayName } from "@/lib/getDisplayName";
import { cn } from "@/lib/utils";

const PREVIEW_TIMEOUT_MS = 12_000;
/** Decrypted plaintext of a community the viewer hasn't joined: dropped soon after the preview closes. */
const PREVIEW_GC_MS = 60_000;

/**
 * A read-only look inside a community from its invite, without joining: the
 * channels the invite reaches and their newest messages, read and folded in
 * memory (`communityPreview.ts`). Nothing is stored or published, so leaving
 * the preview leaves no trace in the account.
 */
export function CommunityPreview({
  bundle,
  communityId,
  name,
  onBack,
  joinSlot,
}: {
  bundle: InviteBundle;
  communityId: string;
  name: string;
  onBack: () => void;
  /** The Join (or sign-in) action, owned by the caller. */
  joinSlot: React.ReactNode;
}) {
  const intl = useIntl();
  const { nostr } = useNostr();

  const community = useMemo(() => {
    try {
      return rehydrateCommunity(bundleToEntry(bundle));
    } catch {
      return undefined;
    }
  }, [bundle]);

  const control = useQuery({
    queryKey: ["concord", "preview", "control", communityId, bundle.root_epoch],
    queryFn: ({ signal }) =>
      foldBundleControl(nostr, bundle, AbortSignal.any([signal, AbortSignal.timeout(PREVIEW_TIMEOUT_MS)])),
    enabled: Boolean(community),
    staleTime: PREVIEW_GC_MS,
    gcTime: PREVIEW_GC_MS,
    retry: 1,
  });
  const folded = control.data?.folded;

  // Before the fold, `channelsView` knows only the bundle's private channels.
  const channels = useMemo(
    () => (community && control.isSuccess ? channelsView(community, folded).filter((c) => c.view !== "voice") : []),
    [community, control.isSuccess, folded],
  );
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const channel = channels.find((c) => c.idHex === picked) ?? channels[0];

  const messages = useQuery({
    queryKey: ["concord", "preview", "channel", communityId, channel?.idHex ?? null, bundle.root_epoch],
    queryFn: async ({ signal }) => (await readPreviewChannel(nostr, community!, channel!, folded, signal)).map(openedToChatMsg),
    enabled: Boolean(community && channel),
    staleTime: PREVIEW_GC_MS,
    gcTime: PREVIEW_GC_MS,
    retry: 1,
  });

  const loadingChannels = !community || control.isPending;
  const loadingMessages = loadingChannels || (Boolean(channel) && messages.isPending);

  return (
    <div className="relative flex flex-1 flex-col min-h-0 h-full safe-area-top">
      <header className="relative h-12 touch:h-[3.25rem] mx-gutter mt-1 sidebar:mt-3 px-2 sidebar:px-3 flex items-center gap-2 shrink-0 clip-corner-lg bg-chrome">
        <Button
          variant="ghost"
          size="icon"
          aria-label={intl.formatMessage({ id: "communityPreview.back", defaultMessage: "Back to the invite" })}
          className="size-9 touch:size-11 shrink-0"
          onClick={onBack}
        >
          <ChevronLeft className="size-5" />
        </Button>
        <CommunityAvatar name={name} communityId={communityId} icon={bundle.icon} className="size-7 text-sm" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-semibold leading-tight">{name}</h1>
          <p className="flex items-center gap-1 truncate text-2xs leading-tight text-muted-foreground">
            <Eye className="size-3 shrink-0" />
            <FormattedMessage id="communityPreview.badge" defaultMessage="Preview · you haven't joined" />
          </p>
        </div>
        <div className="flex shrink-0 items-center">{joinSlot}</div>
      </header>

      <nav
        aria-label={intl.formatMessage({ id: "communityPreview.channels", defaultMessage: "Channels" })}
        className="mx-gutter mt-2 flex shrink-0 gap-1.5 overflow-x-auto pb-1"
      >
        {loadingChannels ? (
          [0, 1, 2].map((i) => <Skeleton key={i} className="h-9 w-24 shrink-0 clip-corner" />)
        ) : (
          channels.map((c) => (
            <Button
              key={c.idHex}
              variant={c.idHex === channel?.idHex ? "secondary" : "ghost"}
              size="sm"
              className={cn("h-9 touch:h-11 shrink-0 clip-corner", c.idHex !== channel?.idHex && "text-muted-foreground")}
              aria-pressed={c.idHex === channel?.idHex}
              onClick={() => setPicked(c.idHex)}
            >
              {c.isPrivate ? <Lock className="size-3.5" /> : <Hash className="size-3.5" />}
              <span className="max-w-40 truncate">{c.name}</span>
            </Button>
          ))
        )}
      </nav>

      {/* Reversed so the newest message sits at the bottom, as in a channel. */}
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-3">
          {loadingMessages ? (
            <MessageSkeletons />
          ) : !channel || messages.isError || (messages.data?.length ?? 0) === 0 ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
              <MessagesSquare className="size-8" />
              {!channel ? (
                <FormattedMessage id="communityPreview.noChannels" defaultMessage="Nothing here can be read without joining." />
              ) : messages.isError ? (
                <FormattedMessage id="communityPreview.loadFailed" defaultMessage="Couldn't read this channel's messages." />
              ) : (
                <FormattedMessage id="communityPreview.empty" defaultMessage="No recent messages in this channel." />
              )}
            </div>
          ) : (
            <>
              <p className="mb-4 text-center text-xs text-muted-foreground">
                <FormattedMessage
                  id="communityPreview.latestOnly"
                  defaultMessage="Showing the latest messages. Join to read the full history."
                />
              </p>
              <ol className="space-y-3">
                {messages.data!.map((m) => (
                  <PreviewMessage key={m.id} message={m} />
                ))}
              </ol>
            </>
          )}
        </div>
      </div>

      <footer className="mx-gutter mb-2 mt-1 flex shrink-0 items-center gap-2 clip-corner-lg bg-secondary/60 px-3 py-3 text-sm text-muted-foreground safe-area-bottom">
        <Eye className="size-4 shrink-0" />
        <FormattedMessage
          id="communityPreview.readOnly"
          defaultMessage="You're previewing this community. Join to send messages."
        />
      </footer>
    </div>
  );
}

function MessageSkeletons() {
  return (
    <div className="space-y-4">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="flex gap-3">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3.5 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

const PreviewMessage = memo(function PreviewMessage({ message }: { message: ChatMsg }) {
  const intl = useIntl();
  const author = useAuthor(message.pubkey);
  const metadata = author.data?.metadata;
  const displayName = getDisplayName(metadata, message.pubkey);
  const when = new Date(message.created_at * 1000);
  return (
    <li className="flex gap-3">
      <UserAvatar
        pubkey={message.pubkey}
        metadata={metadata}
        imeta={author.data?.imeta?.picture}
        name={displayName}
        className="size-9 shrink-0"
        fallbackClassName="font-semibold"
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <span className="truncate font-medium">
            <DisplayName pubkey={message.pubkey} name={displayName} />
          </span>
          <time
            dateTime={when.toISOString()}
            className="shrink-0 text-2xs text-muted-foreground"
          >
            {when.toLocaleString(intl.locale, { dateStyle: "medium", timeStyle: "short" })}
          </time>
        </p>
        <ChatContent event={message} className="text-chat" />
      </div>
    </li>
  );
});
