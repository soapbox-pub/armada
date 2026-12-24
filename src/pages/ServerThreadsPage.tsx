import { useNostr } from "@nostrify/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ExternalLink, MessagesSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";

import { ChatHeaderAction } from "@/components/chat/ChatHeader";
import { Nip29ThreadDetail } from "@/components/chat/Nip29ThreadDetail";
import { ChannelSidebar } from "@/components/layout/ChannelSidebar";
import { ServerRail } from "@/components/layout/ServerRail";
import { SwipeReveal } from "@/components/layout/SwipeReveal";
import { ServerScopeProvider } from "@/components/ServerScopeProvider";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ForumFeed } from "@/concord/components/ForumFeed";
import { NewPostPane } from "@/concord/components/NewPostPane";
import { type ForumPost, forumPosts, type ForumSort } from "@/concord/lib/forum";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useGroupMembership } from "@/hooks/useGroupMembership";
import { useCreateNip29Thread } from "@/hooks/useNip29ForumThreads";
import { channelReadKey, useReadStateActions } from "@/hooks/useReadState";
import { useRelayGroups } from "@/hooks/useRelayGroups";
import { serverThreadsKey, useServerThreads } from "@/hooks/useServerThreads";
import { useUserGroupList } from "@/hooks/useUserGroupList";
import { common, FormattedMessage, t, useIntl } from "@/i18n";
import { groupRefsOn, KIND_THREAD, relayRejectionMessage } from "@/lib/nip29";
import { channelTree, groupSupportsKind } from "@/lib/nip29Channels";
import { nip29ThreadTitle } from "@/lib/nip29Threads";
import { routeParamToRelay } from "@/lib/platform";
import { chatRoute } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { activateScope, nip29Scope } from "@/wire/activation";

import type { NostrRumor } from "@/lib/nostrRumor";

/** The Select's value for no channel; Radix refuses an empty one, and no group id has a space. */
const GENERAL = "no channel";
const NEVER_NEW = () => false;
const groupIdOf = (thread: NostrRumor) => thread.tags.find(([n, v]) => n === "h" && v)?.[1] ?? "";

/** A thread beside the list. Writing in a channel's needs membership; "General" is the relay's to refuse. */
function ServerThreadDetail({ root, relayUrl, latest, onClose, onChanged }: {
  root: NostrRumor;
  relayUrl: string;
  /** When its newest comment was made. */
  latest: number;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { markRead } = useReadStateActions();
  const inChannel = Boolean(groupIdOf(root));
  // A channel's own page marks its threads read; "General" has no other.
  useEffect(() => {
    if (!inChannel) markRead(channelReadKey(relayUrl, ""), latest);
  }, [inChannel, relayUrl, latest, markRead]);
  const { user } = useCurrentUser();
  const groupId = groupIdOf(root);
  const { data: membership } = useGroupMembership(relayUrl, groupId || undefined);
  const { data: list } = useUserGroupList();
  const joined = groupRefsOn(list?.groups ?? [], relayUrl).some((ref) => ref.id === groupId);
  return (
    <Nip29ThreadDetail
      root={root}
      relayUrl={relayUrl}
      groupId={groupId}
      canWrite={Boolean(user && (!groupId || joined || membership?.isMember))}
      onClose={onClose}
      onReplied={onChanged}
      onDeleted={(event) => {
        if (event.id === root.id) onClose();
        onChanged();
      }}
    />
  );
}

/** Every thread on a NIP-29 server, including those started in no channel ("General"). */
export function ServerThreadsPage() {
  const { server, threadRoot, messageId } = useParams<{ server: string; threadRoot?: string; messageId?: string }>();
  const relayUrl = server ? routeParamToRelay(server) : undefined;
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const [channelsOpen, setChannelsOpen] = useState(false);
  const [selected, setSelected] = useState<NostrRumor | undefined>(undefined);
  const [writing, setWriting] = useState(false);
  const [sort, setSort] = useState<ForumSort>("active");

  const { data: groups } = useRelayGroups(relayUrl);
  const groupIds = useMemo(() => (groups ?? []).map((g) => g.id), [groups]);
  const names = useMemo(() => new Map((groups ?? []).map((g) => [g.id, g.name])), [groups]);
  const { threads, repliesFor, isLoading, isError, refetch } = useServerThreads(relayUrl, groupIds);
  // Where a new thread goes; "" is General. Only channels this account can write in.
  const [target, setTarget] = useState("");
  const createThread = useCreateNip29Thread(relayUrl ?? "", target);
  const { data: list } = useUserGroupList();
  const targets = useMemo(() => {
    const joined = new Set(groupRefsOn(list?.groups ?? [], relayUrl ?? "").map((ref) => ref.id));
    return channelTree(groups ?? []).filter(({ group }) => joined.has(group.id) && groupSupportsKind(group, KIND_THREAD));
  }, [groups, list, relayUrl]);

  useEffect(() => {
    if (relayUrl) activateScope(nip29Scope(relayUrl));
    setSelected(undefined);
    setWriting(false);
    setTarget("");
  }, [relayUrl]);

  // `/threads/t/<root>` from a notification or the inbox: a thread older than the list is fetched.
  const listed = threadRoot ? threads.find((e) => e.id === threadRoot) : undefined;
  const { data: fetched } = useQuery({
    queryKey: ["nip29", "server-thread", relayUrl, threadRoot],
    queryFn: async ({ signal }) => (await nostr.relay(relayUrl!).query(
      [{ ids: [threadRoot!], kinds: [KIND_THREAD], limit: 1 }],
      { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
    ))[0] ?? null,
    enabled: Boolean(relayUrl && threadRoot && !listed && !isLoading),
    retry: 1,
  });
  const routed = listed ?? fetched ?? undefined;
  const routedId = routed?.id;
  const routedRef = useRef(routed);
  routedRef.current = routed;
  // By `messageId` too: a second notification can name another comment of the open thread.
  useEffect(() => {
    if (routedId) setSelected(routedRef.current);
  }, [routedId, messageId]);
  const closeThread = useCallback(() => {
    setSelected(undefined);
    if (threadRoot && relayUrl) navigate(chatRoute({ kind: "nip29", relayUrl, pane: "threads" }), { replace: true });
  }, [threadRoot, relayUrl, navigate]);

  const posts = useMemo(
    () => forumPosts(threads, repliesFor, { sort, titleOf: nip29ThreadTitle }),
    [threads, repliesFor, sort],
  );
  const general = intl.formatMessage({ id: "serverThreads.general", defaultMessage: "General" });
  const labelOf = useCallback((post: ForumPost) => {
    const id = groupIdOf(post.root);
    return id ? `#${names.get(id) ?? id}` : general;
  }, [names, general]);
  const open = useCallback((post: ForumPost) => setSelected(post.root), []);
  const refresh = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: serverThreadsKey(relayUrl) }),
    [queryClient, relayUrl],
  );

  if (!relayUrl) return <Navigate to="/" replace />;
  const selectedGroup = selected ? groupIdOf(selected) : "";

  return (
    <ServerScopeProvider relayUrl={relayUrl}>
      <SwipeReveal
        open={channelsOpen}
        onReveal={() => setChannelsOpen(true)}
        onClose={() => setChannelsOpen(false)}
        underlay={
          <>
            <ServerRail />
            <ChannelSidebar relayUrl={relayUrl} onNavigate={() => setChannelsOpen(false)} className="touch:max-sidebar:flex-1" />
          </>
        }
      >
        <main className="flex-1 min-w-0 flex flex-col safe-area-top h-full">
          <header className="relative h-12 touch:h-[3.25rem] mx-gutter mt-2 sidebar:mt-3 px-2 touch:px-1 touch:[--pad:0.25rem] flex items-center gap-1.5 shrink-0 clip-panel bg-chrome">
            <Button
              variant="ghost"
              size="icon"
              aria-label={intl.formatMessage({ id: "serverThreads.backToChannels", defaultMessage: "Back to channels" })}
              className="size-8 touch:size-11 shrink-0 sidebar:hidden"
              onClick={() => setChannelsOpen(true)}
            >
              <ChevronLeft className="size-5" />
            </Button>
            <MessagesSquare className="size-5 text-muted-foreground shrink-0" />
            <h1 className="min-w-0 flex-1 font-semibold truncate leading-tight">
              <FormattedMessage id="serverThreads.title" defaultMessage="Threads" />
            </h1>
            {selected && selectedGroup && (
              <ChatHeaderAction
                icon={ExternalLink}
                label={intl.formatMessage({ id: "serverThreads.openInChannel", defaultMessage: "Open in channel" })}
                onClick={() => navigate(chatRoute({ kind: "nip29", relayUrl, groupId: selectedGroup, threadRoot: selected.id }))}
              />
            )}
          </header>

          <div className="flex flex-1 min-h-0">
            <div className={cn("min-h-0 min-w-0 flex-1 flex-col", selected ? "hidden sidebar:flex" : "flex")}>
              {writing ? (
                <NewPostPane
                  threads
                  className="flex-1 min-h-0"
                  channelName={general}
                  destination={targets.length > 0 && (
                    <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      <label htmlFor="thread-channel" className="shrink-0">
                        <FormattedMessage id="serverThreads.postIn" defaultMessage="New thread in" />
                      </label>
                      <Select value={target || GENERAL} onValueChange={(v) => setTarget(v === GENERAL ? "" : v)}>
                        <SelectTrigger id="thread-channel" className="h-8 w-auto min-w-36 max-w-full touch:h-11"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value={GENERAL}>{general}</SelectItem>
                          {targets.map(({ group, depth }) => (
                            <SelectItem key={group.id} value={group.id}>{"\u2003".repeat(depth)}#{group.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  relayUrl={relayUrl}
                  groupId="" // the draft is keyed by it, and must survive picking another channel
                  onSubmit={async (title, content, tags) => {
                    const event = await createThread(title, content, tags).catch((e: unknown) => {
                      // relay29 and its like hold nothing outside a channel.
                      if (target || !/missing group|`h`/i.test(relayRejectionMessage(e))) throw e;
                      throw new Error(t({
                        id: "serverThreads.needsChannel",
                        defaultMessage: "This server only takes threads inside a channel. Pick one above.",
                      }));
                    });
                    setWriting(false);
                    setSelected(event);
                    refresh();
                  }}
                  onCancel={() => setWriting(false)}
                />
              ) : isError && threads.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                  <p><FormattedMessage id="serverThreads.unreachable" defaultMessage="Couldn't load this server's threads." /></p>
                  <Button variant="secondary" size="sm" className="touch:h-11" onClick={() => void refetch()}>
                    <FormattedMessage {...common.retry} />
                  </Button>
                </div>
              ) : (
                <ForumFeed
                  threads
                  className="flex-1 min-h-0"
                  posts={posts}
                  sort={sort}
                  onSortChange={setSort}
                  isLoading={isLoading}
                  onOpen={open}
                  isNew={NEVER_NEW}
                  labelOf={labelOf}
                  onNewPost={user ? () => setWriting(true) : undefined}
                />
              )}
            </div>
            {selected && (
              <div className="flex flex-1 min-h-0 min-w-0">
                <ServerThreadDetail
                  key={selected.id}
                  root={selected}
                  relayUrl={relayUrl}
                  latest={repliesFor(selected.id).at(-1)?.created_at ?? selected.created_at}
                  onClose={closeThread}
                  onChanged={refresh}
                />
              </div>
            )}
          </div>
        </main>
      </SwipeReveal>
    </ServerScopeProvider>
  );
}
