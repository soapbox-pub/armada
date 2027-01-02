import { useQueryClient } from "@tanstack/react-query";
import { TimeAgo } from "@/components/TimeAgo";
import { Hash, Loader2, MessageCircle, Server, Settings } from "lucide-react";
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { DisplayName } from "@/components/DisplayName";
import { DeferredRow } from "@/components/DeferredRow";
import { DmAvatar } from "@/components/DmAvatar";
import { UserAvatar } from "@/components/UserAvatar";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAppContext } from "@/hooks/useAppContext";
import { common, defineMessage, FormattedMessage, useIntl, type MessageDescriptor } from "@/i18n";
import { useAuthor } from "@/hooks/useAuthor";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useClosedDms } from "@/hooks/useClosedDms";
import { useDm17Conversations } from "@/hooks/useDm17";
import { useDmConversationName } from "@/hooks/useDmConversationName";
import { useDMConversations } from "@/hooks/useDirectMessages";
import { useEventStore } from "@/hooks/useEventStore";
import { useKnownDmPeers } from "@/hooks/useKnownDmPeers";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { useStableCallback } from "@/hooks/useStableCallback";
import { useNip29Servers } from "@/hooks/useNip29Servers";
import { useLiveCommunities } from "@/concord/hooks/useCommunityList";
import { useLastChannels } from "@/lib/lastChannel";
import { flattenLayout, mergeLayout } from "@/lib/railLayout";
import { getSwitcherVisits, recordSwitcherVisit } from "@/lib/switcherVisits";
import { SettingsOverlayContext } from "@/lib/settingsOverlay";
import {
  buildDmSwitcherEntries,
  buildSwitcherEntries,
  nextChannelRoute,
  searchSwitcherMessages,
  switcherLiveKeys,
  switcherVisitKeys,
  type DmSwitcherEntry,
  type MessageEntry,
  type MessageScope,
  type SwitcherContext,
  type SwitcherEntries,
} from "@/lib/switcher";
import { switcherScore, switcherValue } from "@/lib/switcherMatch";

const EMPTY_ENTRIES: SwitcherEntries = { spaces: [], channels: [] };
const NO_VISITS: Readonly<Record<string, number>> = Object.freeze({});
const NO_DM_VALUES: ReadonlyMap<string, string> = new Map();
/** Keep a blank launcher cheap; searching mounts every row so every name can match. */
const EAGER_DM_RESULTS = 12;
const DM_RESULT_HEIGHT = 52;

/** Result categories; `messages` is channel/community chat, `dms` direct messages. */
type Scope = "all" | "channels" | "servers" | "messages" | "dms";

const SCOPE_TABS: Array<{ value: Scope; label: MessageDescriptor }> = [
  { value: "all", label: defineMessage({ id: "quickSwitcher.scope.all", defaultMessage: "All" }) },
  { value: "messages", label: defineMessage({ id: "quickSwitcher.scope.messages", defaultMessage: "Messages" }) },
  { value: "dms", label: defineMessage({ id: "quickSwitcher.scope.dms", defaultMessage: "DMs" }) },
  { value: "channels", label: defineMessage({ id: "quickSwitcher.scope.channels", defaultMessage: "Channels" }) },
  { value: "servers", label: defineMessage({ id: "quickSwitcher.scope.servers", defaultMessage: "Servers" }) },
];

/** Message corpus for a scope, or null. `dmsDisabled` excludes DMs entirely. */
function messageScopeFor(scope: Scope, dmsDisabled: boolean): MessageScope | null {
  switch (scope) {
    case "all":
      return dmsDisabled ? "channels" : "all";
    case "messages":
      return "channels";
    case "dms":
      return dmsDisabled ? null : "dms";
    default:
      return null;
  }
}

/** Message hit. The cmdk `value` embeds the snippet so cmdk's own filter keeps it. */
function MessageResult({ message, onSelect }: { message: MessageEntry; onSelect: () => void }) {
  const author = useAuthor(message.authorPubkey);
  const name = useScopedDisplayName(message.authorPubkey, author.data?.metadata);
  return (
    <CommandItem value={`${message.content} ${message.key}`} onSelect={onSelect}>
      <UserAvatar
        pubkey={message.authorPubkey}
        metadata={author.data?.metadata}
        imeta={author.data?.imeta?.picture}
        name={name}
        className="mr-2 size-7 shrink-0"
        fallbackClassName="text-xs"
      />
      <div className="flex min-w-0 flex-col">
        <span className="truncate">{message.content}</span>
        <span className="truncate text-xs text-muted-foreground">
          <DisplayName pubkey={message.authorPubkey} name={name} />
          {" · "}
          {message.dmPeers ? (
            <FormattedMessage
              id="quickSwitcher.dmMessageSource"
              defaultMessage="Direct message · {conversation}"
              values={{ conversation: <DmMessageSource peers={message.dmPeers} /> }}
            />
          ) : (
            message.source
          )}
          {" · "}
          <TimeAgo timestamp={message.createdAt} />
        </span>
      </div>
    </CommandItem>
  );
}

function DmMessageSource({ peers }: { peers: readonly string[] }) {
  const { user } = useCurrentUser();
  const { name } = useDmConversationName(peers, user?.pubkey);
  return <>{name}</>;
}

/**
 * A DM destination. Its names resolve here, per row, so it reports its ranking
 * value to the switcher, and stays mounted but `hidden` while it doesn't match.
 */
function DmResult({
  conversation,
  self,
  recency,
  hidden,
  onValue,
  onSelect,
}: {
  conversation: DmSwitcherEntry;
  self: string | undefined;
  /** Unix seconds this conversation was last opened or active. */
  recency: number;
  hidden: boolean;
  onValue: (key: string, value: string) => void;
  onSelect: () => void;
}) {
  const { name, searchText } = useDmConversationName(conversation.peers, self);
  const value = switcherValue("dm", name, searchText, conversation.key, recency);
  useEffect(() => onValue(conversation.key, value), [onValue, conversation.key, value]);
  if (hidden) return null;
  return (
    <CommandItem
      value={value}
      onSelect={onSelect}
    >
      <DmAvatar
        peers={conversation.peers}
        selfPubkey={self}
        sizePx={28}
        className="mr-2 size-7"
      />
      <div className="flex min-w-0 flex-col">
        <span className="truncate">{name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {conversation.peers.length > 1 ? (
            <FormattedMessage
              id="quickSwitcher.peopleCount"
              defaultMessage="{count, plural, one {# person} other {# people}}"
              values={{ count: conversation.peers.length }}
            />
          ) : (
            <FormattedMessage id="quickSwitcher.directMessage" defaultMessage="Direct message" />
          )}
        </span>
      </div>
    </CommandItem>
  );
}

/**
 * Quick switcher (Ctrl/Cmd+K) across servers, communities, channels, DMs and
 * settings; also Alt+↑/↓ channel hopping. Mounted once in {@link MainLayout}.
 */
export function QuickSwitcher() {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const eventStore = useEventStore();
  const { user } = useCurrentUser();
  const { config } = useAppContext();

  const liveServers = useNip29Servers();
  const communities = useLiveCommunities();
  // Globally mounted, so NIP-17 stays non-interactive: Ctrl+K must never prompt a signer.
  const { conversations: legacyDms, isLoading: legacyDmsLoading } = useDMConversations();
  const { conversations: dm17Dms, isLoading: dm17DmsLoading } = useDm17Conversations();
  const { isKnown, displayLoading: dmTrustLoading } = useKnownDmPeers();
  const { reopen: reopenDm } = useClosedDms();
  const dmEntriesLoading =
    Boolean(user) && (legacyDmsLoading || dm17DmsLoading || dmTrustLoading);

  const dmEntries = useMemo(() => {
    if (!user || config.dmsDisabled || dmEntriesLoading) return [];
    return buildDmSwitcherEntries(legacyDms, dm17Dms, {
      self: user.pubkey,
      pinned: config.pinnedDms,
      started: config.startedDms,
      isKnown,
    });
  }, [
    user,
    legacyDms,
    dm17Dms,
    config.dmsDisabled,
    config.pinnedDms,
    config.startedDms,
    dmEntriesLoading,
    isKnown,
  ]);
  const allowedDmKeys = useMemo(() => new Set(dmEntries.map((entry) => entry.key)), [dmEntries]);

  // Same ordering as the ServerRail (layout with folders flattened).
  const orderedKeys = useMemo(() => {
    const liveKeys = switcherLiveKeys(liveServers, communities);
    const live = new Set(liveKeys);
    return flattenLayout(mergeLayout(config.railLayout, liveKeys)).filter((key) => live.has(key));
  }, [liveServers, communities, config.railLayout]);

  const ctx = useMemo<SwitcherContext>(
    () => ({
      queryClient,
      eventStore,
      communities: new Map(communities.map((c) => [c.community_id, c])),
      self: user?.pubkey,
    }),
    [queryClient, eventStore, communities, user?.pubkey],
  );
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  // Snapshot entries on open; async because Concord channels come from IndexedDB.
  const [entries, setEntries] = useState<SwitcherEntries>(EMPTY_ENTRIES);
  useEffect(() => {
    if (!open) {
      setEntries(EMPTY_ENTRIES);
      return;
    }
    let live = true;
    void buildSwitcherEntries(orderedKeys, ctx).then((e) => {
      if (live) setEntries(e);
    });
    return () => {
      live = false;
    };
  }, [open, orderedKeys, ctx]);

  // Message search is query-driven (too many to preload): debounced scan of on-device stores.
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [messages, setMessages] = useState<MessageEntry[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    if (!open) {
      setQuery("");
      setScope("all");
    }
  }, [open]);
  useEffect(() => {
    const needle = query.trim();
    const searchScope = messageScopeFor(scope, config.dmsDisabled);
    if (!open || !needle || !searchScope) {
      setMessages([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let live = true;
    const handle = setTimeout(() => {
      void searchSwitcherMessages(needle, entries.channels, ctx, {
        scope: searchScope,
        // Filter request-tier DMs before the result caps so they can't crowd out real hits.
        allowedDmConversationKeys: allowedDmKeys,
      }).then((m) => {
        if (live) {
          setMessages(m);
          setSearching(false);
        }
      });
    }, 150);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [open, query, scope, entries.channels, ctx, allowedDmKeys, config.dmsDisabled]);

  const scopeTabs = useMemo(
    () => (config.dmsDisabled ? SCOPE_TABS.filter((t) => t.value !== "dms") : SCOPE_TABS),
    [config.dmsDisabled],
  );
  const lastChannels = useLastChannels();
  // Snapshot on open: recording a visit on every navigation mustn't re-render this.
  const visits = useMemo(() => (open ? getSwitcherVisits() : NO_VISITS), [open]);
  const visitedAt = (key: string) => (visits[key] ?? 0) / 1000;
  useEffect(() => {
    recordSwitcherVisit(switcherVisitKeys(location.pathname));
  }, [location.pathname]);
  const dmSectionActive = !config.dmsDisabled && (scope === "all" || scope === "dms");

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  const settings = useContext(SettingsOverlayContext);
  const openSettings = () => {
    setOpen(false);
    settings.show();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const path = location.pathname;
        if (!path.startsWith("/s/") && !path.startsWith("/c/")) return;
        e.preventDefault();
        const dir = e.key === "ArrowDown" ? 1 : -1;
        void nextChannelRoute(path, dir, ctxRef.current).then((to) => {
          if (to) navigate(to);
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [location.pathname, navigate]);

  // Ranked here rather than by cmdk, which doesn't re-sort rows mounted mid-search.
  const typed = query.trim() !== "";
  const now = Date.now() / 1000;
  const [dmValues, setDmValues] = useState<ReadonlyMap<string, string>>(NO_DM_VALUES);
  useEffect(() => {
    if (!open) setDmValues(NO_DM_VALUES);
  }, [open]);
  const reportDmValue = useStableCallback((key: string, value: string) => {
    setDmValues((prev) => (prev.get(key) === value ? prev : new Map(prev).set(key, value)));
  });

  const channelRows = (scope === "all" || scope === "channels" ? entries.channels : []).map((c) => {
    const value = switcherValue(
      lastChannels[c.spaceKey] === c.id ? "recentChannel" : "channel",
      c.name,
      c.spaceName,
      c.key,
      visitedAt(c.key),
    );
    return {
      score: typed ? switcherScore(value, query, now) : 1,
      node: (
        <CommandItem key={c.key} value={value} onSelect={() => go(c.route)}>
          <Hash className="mr-2 size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{c.name}</span>
          <span className="ml-2 truncate text-xs text-muted-foreground">{c.spaceName}</span>
        </CommandItem>
      ),
    };
  });
  const spaceRows = (scope === "all" || scope === "servers" ? entries.spaces : []).map((sp) => {
    const value = switcherValue("space", sp.name, "", sp.key, visitedAt(sp.key));
    return {
      score: typed ? switcherScore(value, query, now) : 1,
      node: (
        <CommandItem key={sp.key} value={value} onSelect={() => go(sp.route)}>
          <Server className="mr-2 size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{sp.name}</span>
        </CommandItem>
      ),
    };
  });
  const dmRows = (dmSectionActive ? dmEntries : []).map((conversation, index) => {
    const reported = dmValues.get(conversation.key);
    // Unscored until its row has resolved its names.
    const score = !typed ? 1 : reported ? switcherScore(reported, query, now) : 0;
    return {
      score,
      dm: true,
      node: (
        <DeferredRow
          // Reset the latch when the search clears so the blank launcher stays cheap.
          key={`${conversation.key}:${typed ? "search" : "idle"}`}
          active={!typed && index >= EAGER_DM_RESULTS}
          minHeight={DM_RESULT_HEIGHT}
        >
          <DmResult
            conversation={conversation}
            self={user?.pubkey}
            recency={Math.max(visitedAt(conversation.key), conversation.createdAt)}
            hidden={score === 0}
            onValue={reportDmValue}
            onSelect={() => {
              // Explicit reopen, or it'd vanish again after navigating away.
              reopenDm(conversation.key);
              go(conversation.route);
            }}
          />
        </DeferredRow>
      ),
    };
  });
  // Stable sort: equal scores keep channels, servers, then DMs. Unmatched DM rows
  // stay mounted (rendering nothing) so they can still report their names.
  const ranked: ReactNode[] = typed
    ? [...channelRows, ...spaceRows, ...dmRows]
        .filter((r) => r.score > 0 || ("dm" in r && r.dm))
        .sort((a, b) => b.score - a.score)
        .map((r) => r.node)
    : [];
  const gotoRows = [
    ...(config.dmsDisabled
      ? []
      : [
          {
            value: switcherValue(
              "goto",
              intl.formatMessage({ id: "quickSwitcher.goTo.directMessages", defaultMessage: "Direct messages" }),
              "direct messages dms",
              "goto:dm",
            ),
            node: (value: string) => (
              <CommandItem key="goto:dm" value={value} onSelect={() => go("/dm")}>
                <MessageCircle className="mr-2 size-4 shrink-0 text-muted-foreground" />
                <FormattedMessage id="quickSwitcher.goTo.directMessages" defaultMessage="Direct messages" />
              </CommandItem>
            ),
          },
        ]),
    {
      value: switcherValue("goto", intl.formatMessage(common.settings), "settings preferences", "goto:settings"),
      node: (value: string) => (
        <CommandItem key="goto:settings" value={value} onSelect={openSettings}>
          <Settings className="mr-2 size-4 shrink-0 text-muted-foreground" />
          <FormattedMessage {...common.settings} />
        </CommandItem>
      ),
    },
  ].filter((g) => !typed || switcherScore(g.value, query, now) > 0);

  return (
    <CommandDialog open={open} onOpenChange={setOpen} shouldFilter={false}>
      <CommandInput placeholder={intl.formatMessage({ id: "quickSwitcher.placeholder", defaultMessage: "Where would you like to go?" })} onValueChange={setQuery} />
      {/* Prevent mousedown so the input keeps focus. */}
      <div
        className="flex flex-wrap gap-1 border-b border-chrome px-3 py-2"
        onMouseDown={(e) => e.preventDefault()}
      >
        <ToggleGroup
          type="single"
          value={scope}
          onValueChange={(v) => setScope((v || "all") as Scope)}
          className="flex flex-wrap justify-start gap-1"
        >
          {scopeTabs.map((t) => (
            <ToggleGroupItem
              key={t.value}
              value={t.value}
              className="h-auto px-3 py-1.5 touch:py-2.5 text-sm font-normal clip-corner-lg text-muted-foreground hover:bg-foreground/5 hover:text-foreground data-[state=on]:bg-primary data-[state=on]:font-medium data-[state=on]:text-primary-foreground"
            >
              <FormattedMessage {...t.label} />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <CommandList>
        {/* An in-flight search isn't "no results". */}
        {!searching && !(dmEntriesLoading && dmSectionActive) && (
          <CommandEmpty>
            <FormattedMessage id="quickSwitcher.noResults" defaultMessage="No results found." />
          </CommandEmpty>
        )}
        {dmEntriesLoading && dmSectionActive && (
          <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <FormattedMessage id="quickSwitcher.loadingDms" defaultMessage="Loading direct messages…" />
          </div>
        )}
        {searching && messages.length === 0 && (
          <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <FormattedMessage id="quickSwitcher.searchingMessages" defaultMessage="Searching messages…" />
          </div>
        )}
        {/* Typing ranks every destination in one list; blank, they're grouped. */}
        {typed ? (
          ranked.length > 0 && <CommandGroup>{ranked}</CommandGroup>
        ) : (
          <>
            {channelRows.length > 0 && (
              <CommandGroup heading={intl.formatMessage({ id: "quickSwitcher.heading.channels", defaultMessage: "Channels" })}>
                {channelRows.map((r) => r.node)}
              </CommandGroup>
            )}
            {spaceRows.length > 0 && (
              <CommandGroup heading={intl.formatMessage({ id: "quickSwitcher.heading.servers", defaultMessage: "Servers" })}>
                {spaceRows.map((r) => r.node)}
              </CommandGroup>
            )}
            {dmRows.length > 0 && (
              <CommandGroup heading={intl.formatMessage({ id: "quickSwitcher.heading.directMessages", defaultMessage: "Direct messages" })}>
                {dmRows.map((r) => r.node)}
              </CommandGroup>
            )}
          </>
        )}
        {messages.length > 0 && (
          <CommandGroup heading={
              scope === "dms"
                ? intl.formatMessage({ id: "quickSwitcher.heading.dmMessages", defaultMessage: "DM messages" })
                : intl.formatMessage({ id: "quickSwitcher.heading.messages", defaultMessage: "Messages" })
            }>
            {messages.map((m) => (
              <MessageResult
                key={m.key}
                message={m}
                onSelect={() => {
                  if (m.dmConversationKey) reopenDm(m.dmConversationKey);
                  go(m.route);
                }}
              />
            ))}
          </CommandGroup>
        )}
        {scope === "all" && gotoRows.length > 0 && (
          <CommandGroup heading={intl.formatMessage({ id: "quickSwitcher.heading.goTo", defaultMessage: "Go to" })}>
            {gotoRows.map((g) => g.node(g.value))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}
