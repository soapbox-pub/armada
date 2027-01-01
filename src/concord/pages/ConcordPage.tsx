import { observedAuthors } from "@/concord/lib/observedAuthors";
import { useCommunityRumors } from "@/concord/hooks/useCommunityRumors";
import { AtSign, Ban, CalendarClock, CheckCheck, Copy, Crown, Folder, FolderGit2, GripVertical, Hash, Headphones, Info, KeyRound, Loader2, Lock, LogOut, Megaphone, Gem, MessageSquareText, MessagesSquare, Pause, Pencil, Phone, Pin, Play, Plus, RefreshCw, Rss, Search, Settings, Shield, ShieldAlert, ShieldOff, Tag, Timer, Trash2, UserMinus, UserPlus, X, type LucideIcon } from "lucide-react";
import { createRef, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type UIEvent } from "react";
import { Navigate, useLocation, useNavigationType, useSearchParams } from "react-router-dom";

import { AppStageSlot } from "@/components/chat/AppStage";
import { KeptTimelines, ScopedTimeline, useKeptTimelines } from "@/components/chat/keptTimelines";
import { MountWhenOpened } from "@/components/MountWhenOpened";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button-variants";
import { CallStageSlot } from "@/components/chat/CallStageSlot";
import { ChatComposer } from "@/components/chat/ChatComposer";
import { ChatMessage } from "@/components/chat/ChatMessage";
import { getQuoteReplyToId } from "@/components/chat/messageHelpers";
import { replyExcerptOf } from "@/lib/replyExcerpt";
import { ReplyContext } from "@/components/chat/ReplyContext";
import { useConcordReplyParents } from "@/concord/hooks/useReplyParents";
import { AccountBar } from "@/components/auth/AccountBar";
import { JoinButton } from "@/components/auth/JoinButton";
import { MemberList } from "@/components/chat/MemberList";
import { MentionRosterContext } from "@/components/chat/mentionRoster";
import { CommunityAboutDialog } from "@/concord/components/CommunityAboutDialog";
import { CommunityBoosters } from "@/concord/components/CommunityBoosters";
import { useCommunityDiscoverListings } from "@/concord/hooks/useDiscoverListings";
import type { RolePickerOption } from "@/components/chat/RolePickerItems";
import { ProfileRelayHints } from "@/components/ProfileRelayHints";
import { ChannelCategoryHeading } from "@/concord/components/ChannelCategoryHeading";
import { CategoryNameDialog } from "@/concord/components/CategoryNameDialog";
import { DuplicateChannelDialog } from "@/concord/components/DuplicateChannelDialog";
import { logSync } from "@/lib/syncLog";
import { isReadingNow, onReadingResumed } from "@/lib/activeRooms";
import { useRankedCategoryControls } from "@/concord/components/RankedCategoryControls";
import { mayConnect } from "@/concord/lib/callGate";
import { sendsIn } from "@/concord/lib/writerKeys";
import { reactsIn } from "@/concord/lib/channelJudges";
import { categoryOrder } from "@/concord/lib/rankedWrites";
import { MemberTimeoutDialog } from "@/concord/components/MemberTimeoutDialog";
import { categoryKey, categoryNames, groupChannelsByCategory, mutedGroupIds, withRankedCategories } from "@/concord/lib/channelCategory";
import {
  applyArrangement,
  arrangedBefore,
  dropChanges,
  arrangementSettled,
  pendingFromPlan,
  planChannelDrop,
  type PendingArrangement,
} from "@/concord/lib/channelArrangement";
import { useChannelDrag, type ChannelDrop, type ChannelDropSlot } from "@/concord/hooks/useChannelDrag";
import { isSameDay } from "@/components/chat/dayLabel";
import { DateSeparator, MessageTimeline, type MessageTimelineHandle } from "@/components/chat/MessageTimeline";
import { UndividedRowsContext } from "@/components/chat/undividedRows";
import { ThreadPanelSlot } from "@/components/chat/ThreadPanelSlot";
import { useThreadPanel } from "@/hooks/useThreadPanel";
import { useKeyedMemo } from "@/hooks/useKeyedMemo";
import { useTimelineFocus } from "@/hooks/useTimelineFocus";
import { useStableNavigate } from "@/hooks/useStableNavigate";
import { CalendarEventsBar } from "@/components/chat/CalendarEventsBar";
import { PinnedBar } from "@/concord/components/PinnedBar";
import { ThreadPanel } from "@/components/chat/ThreadPanel";
import { GitTimelineRow, TicketSidePanel } from "@/components/chat/GitTimeline";
import { isGitTimelineEntry, mergeChannelTimeline, type ChannelTimelineEntry, type MemberJoinedTimelineEntry } from "@/components/chat/channelTimeline";
import { MemberJoinedNotice } from "@/concord/components/MemberJoinedNotice";
import { announcementChannel, groupMemberJoins, joinAnnouncements } from "@/concord/lib/joinAnnouncements";
import { TypingIndicator } from "@/components/chat/TypingIndicator";
import { useVoiceActionsFor } from "@/concord/hooks/useVoiceActions";
import { VoiceModerationContext } from "@/contexts/VoiceModerationContext";
import { CallTransportCounts, VoiceParticipantList } from "@/components/VoicePresence";
import { AddChannelMembersDialog } from "@/concord/components/AddChannelMembersDialog";
import { ImageLightbox } from "@/concord/components/ImageLightbox";
import { InviteDialog } from "@/concord/components/InviteDialog";
import { ShareToDiscoverDialog } from "@/concord/components/ShareToDiscoverDialog";
import { CommunityDiscoverDialog } from "@/concord/components/CommunityDiscoverDialog";
import { ModerationNav, ModerationView } from "@/concord/components/ModerationView";
import { OverviewView } from "@/concord/components/OverviewView";
import { ApprovalGateSection } from "@/concord/components/ApprovalGateSection";
import { awaitingApproval, gateState } from "@/concord/lib/approvalGate";
import {
  firstModerationPane,
  managedPaneOf,
  MODERATION_TABS,
  type CommunitySettingsTab,
  moderationAccessFor,
  type ModerationAccess,
  type ModerationPane,
} from "@/concord/lib/moderationPanes";
import { reportInboxSecret } from "@/concord/lib/report";
import { isEveryoneMention } from "@/concord/lib/everyoneMention";
import { SuspiciousActivityBanner } from "@/concord/components/SuspiciousActivityBanner";
import { SuspiciousActivityView } from "@/concord/components/SuspiciousActivityView";
import { useSelfRemove } from "@/concord/hooks/useSelfRemove";
import { useLinkAuthorityWatch, useLinkFreshnessWatch, useRetireCommunityLinks, type RetirementOutcome } from "@/concord/hooks/useInvites";
import { dissolveMissToast } from "@/concord/components/dissolveMissToast";
import { ChannelSidebarView } from "@/components/layout/ChannelSidebarView";
import { PaneResizeHandle } from "@/components/layout/PaneResizeHandle";
import { ServerRail } from "@/components/layout/ServerRail";
import {
  ChatHeader,
  ChatHeaderAction,
  ChatHeaderActions,
  ChatHeaderAvatar,
  ChatHeaderBack,
  ChatHeaderMenuTrigger,
  ChatHeaderTitle,
  ChatHeaderViewItems,
  keepItemFocus,
} from "@/components/chat/ChatHeader";
import { ChatSearchBar } from "@/components/chat/ChatSearchBar";
import { ChatShell } from "@/components/chat/ChatShell";
import { useChatEditing } from "@/components/chat/useChatEditing";
import { SyncStatusIndicator } from "@/components/SyncStatusIndicator";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/UserAvatar";
import { SidebarHeaderMenu, SidebarMenuItem, SidebarMenuSeparator } from "@/components/layout/SidebarHeaderMenu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { MenuSheetTile } from "@/components/ui/menu-sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChannelNavContext } from "@/contexts/ChannelNavContext";
import { MemberActionsContext, type MemberActionItem, type MemberActionsValue, type MemberRolePicker } from "@/contexts/MemberActionsContext";
import { MemberRolesContext, type MemberRole, type MemberRolesValue, type StaffTier } from "@/contexts/MemberRolesContext";
import type { AppScope } from "@/contexts/AppsContext";
import { ComposerBoundsProvider } from "@/contexts/ComposerBoundsContext";
import { ConcordMediaHold } from "@/concord/components/ConcordMediaHold";
import { useAppContext } from "@/hooks/useAppContext";
import { usePerfMilestone } from "@/hooks/usePerfMilestone";
import { useActiveRoom } from "@/hooks/useActiveRoom";
import { useCall } from "@/hooks/useCall";
import { useVoiceSwitchGuard } from "@/components/VoiceSwitchGuard";
import { useVoiceActivityField } from "@/hooks/useVoiceActivity";
import { useChannelNavValue } from "@/hooks/useChannelNav";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useIsTouch } from "@/hooks/useIsMobile";
import { useMemberListVisible } from "@/hooks/useMemberListVisible";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { useMobileMembersOverlay } from "@/hooks/useMobileMembersOverlay";
import { useAuthor } from "@/hooks/useAuthor";
import { useChannelGitActivity } from "@/hooks/useChannelGitActivity";
import { useGitProjects } from "@/hooks/useGitProjects";
import { useGitWorkItemActions, type GitWorkItemRepository } from "@/hooks/useGitWorkItemActions";
import { NewChannelDialog, type NewTextChannelOptions, type WizardRepository } from "@/concord/components/NewChannelDialog";
import { ChannelGlyph } from "@/concord/components/ChannelGlyph";
import { ForumFeed } from "@/concord/components/ForumFeed";
import { ForumPostPage } from "@/concord/components/ForumPostPage";
import { NewPostPane } from "@/concord/components/NewPostPane";
import { PostEditDialog } from "@/concord/components/PostEditDialog";
import { isPollPost } from "@/concord/lib/postPoll";
import { forumSettings, managesThreads, mayCommentIn } from "@/concord/lib/forumState";
import { forumPosts, isTitledPost, subjectOf, subjectTags, type ForumPost, type ForumLayout, type ForumSort } from "@/concord/lib/forum";
import { showsAsFeed, toggleForumAsChat, useForumAsChatIds } from "@/concord/lib/forumPresentation";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { NewIssueDialog } from "@/components/projects/NewIssueDialog";
import type { ProjectWorkItem } from "@/components/projects/projectData";
import { useCommunityGitActivity } from "@/hooks/useCommunityGitActivity";
import { useNewMessagesDivider } from "@/hooks/useNewMessagesDivider";
import { useDelayedFlag } from "@/hooks/useDelayedFlag";
import { useSyncTaskInScope } from "@/hooks/useSyncActivity";
import { useSyncTopicState } from "@/sync/useSyncTopic";
import { concordChannelMuteKey, useMutes } from "@/hooks/useMutes";
import { useNotifLevels, concordChannelScopeKey } from "@/hooks/useNotifLevels";
import { concordReadKey, concordThreadReadKey, useReadStateActions, useReadStateSelect } from "@/hooks/useReadState";
import type { ReadStateMap } from "@/contexts/ReadStateContext";
import { useIsBlocked } from "@/lib/blocklistStore";
import { escapeClaimedElsewhere } from "@/lib/escapeClaimed";
import { lastViewWasAllPane, rememberAllPane, rememberLastChannel, useLastChannels, useRememberLastChannel } from "@/lib/lastChannel";
import { homeSkippedOf, type HomeLandingState } from "@/lib/railLayout";
import { usePageCovered } from "@/lib/settingsOverlay";
import { MuteDropdownItem, MutePanelItems } from "@/components/MuteMenu";
import { NotifLevelMenu } from "@/components/NotifLevelMenu";
import { toast } from "@/hooks/useToast";
import { common, defineMessage, FormattedMessage, t, useIntl } from "@/i18n";
import { CommunityNoAccess } from "@/concord/components/CommunityNoAccess";
import { useCommunity, useCommunityEntry, useCommunityList, useIsExcluded, useIsPreviewOnly } from "@/concord/hooks/useCommunityList";
import { holdCommunityPreview } from "@/concord/lib/communityPreview";
import { PreviewBanner, PreviewJoinBar } from "@/concord/components/PreviewJoinBar";
import { channelDecodeDeadEnd } from "@/concord/lib/channelSync";
import { activateScope, concordScope } from "@/wire/activation";
import { useCommunityManagement, useStrandedRecovery } from "@/concord/hooks/useCommunityActions";
import { useChannels, useControlFold, useDissolved } from "@/concord/hooks/useControlPlane";
import { PAUSE_DURATIONS, useCommunityPause } from "@/concord/hooks/usePause";
import { CommunityPauseBanner } from "@/concord/components/CommunityPauseBanner";
import { LegacyControlBanner } from "@/concord/components/LegacyControlBanner";
import { VerifyInvitesBanner } from "@/concord/components/VerifyInvitesBanner";
import { PendingJoinNotice } from "@/concord/components/PendingJoinNotice";
import { usePendingGuestbookJoin } from "@/concord/hooks/usePendingGuestbookJoin";
import { usePins } from "@/concord/hooks/usePins";
import { BanMemberDialog } from "@/concord/components/BanMemberDialog";
import { KickMembersDialog } from "@/concord/components/KickMembersDialog";
import { RotateKeysDialog } from "@/concord/components/RotateKeysDialog";
import type { BanPhase } from "@/concord/hooks/useModeration";
import { hasForeignLiveLinks } from "@/concord/lib/control";
import { replyTargetOf } from "@/concord/lib/chat";
import { isPinnableKind } from "@/concord/lib/pins";
import { communityTimerNotice, messageExpirationOf } from "@/concord/lib/disappearing";
import { scheduleExpiredSweep } from "@/concord/lib/rumorStore";
import { useDecryptedImage } from "@/concord/hooks/useDecryptedImage";
import { useCarryMyNickname, useGuestbook, useGuestbookWalked, useHealBanDepartures, useMemberStanding, useRestoreJoin } from "@/concord/hooks/useGuestbook";
import { useModeration, useReadCutRetry } from "@/concord/hooks/useModeration";
import { useChannelRekey, useLinkRefreshWatch, useRefoundResume, useRekeyFocus, useRekeyStranded, type RefoundProgress } from "@/concord/hooks/useRekey";
import { useCanComment, useCanPost, useCanReact, useUndecryptedWriterKey } from "@/concord/hooks/useWriterAccess";
import { clockNowMs, nowSecs } from "@/lib/relayClock";
import { CommunityNicknamesContext, CommunityPicturesContext } from "@/contexts/CommunityNicknamesContext";
import { isEntitled } from "@/concord/lib/channelAccess";
import { withKeySettle } from "@/concord/lib/keySettle";
import { bytesToHex } from "@/concord/lib/derive";
import { useRelayFollow } from "@/concord/hooks/useRelayFollow";
import { useMemberPanelScope } from "@/concord/hooks/useMemberPanelScope";
import { useGrantReview } from "@/concord/components/accessReview/useGrantReview";
import { useRoleIntent } from "@/concord/hooks/useRoleIntent";
import { useRoles, useStaffKeyWatch } from "@/concord/hooks/useRoles";
import { useSendMessage } from "@/concord/hooks/useChannel";
import { useTransport } from "@/concord/hooks/useTransport";
import { useConcordUnread, type ConcordUnread } from "@/concord/hooks/useConcordUnread";
import { useCommunityFeed } from "@/concord/hooks/useCommunityFeed";
import { useConcordMentions } from "@/concord/hooks/useConcordMentions";
import { useConcordSearch } from "@/concord/hooks/useConcordSearch";
import { SearchFiltersPopover, SearchResultsView, SearchTokenSuggest } from "@/concord/components/Search";
import { EMPTY_SEARCH_FILTERS, resolveTypedTokens, searchText, type SearchFilters } from "@/concord/lib/search";
import { useConcordThreads, type ConcordThread } from "@/concord/hooks/useConcordThreads";
import { useTyping, useTypingPublisher } from "@/concord/hooks/useTyping";
import { resolveVoiceBroker, useVoiceBroker, useVoicePresence } from "@/concord/hooks/useVoice";
import { joinPeerToPeer, peerToPeerAvailable } from "@/concord/hooks/useIrohVoice";
import { communityVoiceRelays } from "@/concord/lib/irohVoice";
import { communityAvBrokers, connectionOf, voiceRowTransports } from "@/concord/lib/voice";
import { useRegisterChannelStreamKeys } from "@/concord/hooks/useStreamAuth";
import { completeMemberlist, timeoutRunning } from "@/concord/lib/guestbook";
import { badgeOf, byDisplayOrder, canActOnMember, canActOnPosition, channelPermissions, everyoneSends, isAuthorized, isAuthorizedIn, MAX_ROLES_PER_MEMBER, Permissions, staffRoleOf, stockTierOf, tierMoves } from "@/concord/lib/roles";
import { channelGitRepositoryAttachments, type Channel, type Community, type ImagePointer } from "@/concord/lib/types";
import { matchGitTicketRepository, parseGitRepositoryAddress, sortAndDedupeGitTimelineActivities, trustedGitStatusAuthors, type GitComment, type GitStatusKind, type GitTicket } from "@/lib/gitActivity";
import { tierChangeConfirm } from "@/lib/memberTierConfirm";
import { cn, pickDefaultChannel } from "@/lib/utils";
import { chatRoute, parseChatRoute, type ChatRoute, type Concord2Pane } from "@/lib/routes";
import { useLegacyFocusParams } from "@/hooks/useLegacyFocusParams";
import { useApps } from "@/hooks/useApps";
import { shortTimeAgo } from "@/lib/formatTime";

import { authorsByRecency, threadSummary } from "@/components/chat/transport";
import type { ChatMsg, MessageCalendar, MessagePoll, MessageReactions, MessageZaps, OnchainZapAnnouncement, SendStatus, ZapPayment } from "@/components/chat/transport";
import { ThumbImg } from "@/components/ui/ThumbImg";
import { lazyWithReload } from "@/lib/chunkReload";
import { useStableCallback } from "@/hooks/useStableCallback";
import type { NostrRumor } from "@/lib/nostrRumor";
import { useHostedHook } from "@/hooks/useHostedHook";
import { FORM_BAR, FORM_SCROLLER } from "@/components/settings/formColumn";

// Off the channel's first paint: each is a pane, a dialog or a state the page opens into rarely.
const CommunitySettingsView = lazy(lazyWithReload(() => import("@/concord/components/CommunitySettingsView").then((m) => ({ default: m.CommunitySettingsView }))));
const ProjectsView = lazy(lazyWithReload(() => import("@/components/projects/ProjectsView").then((m) => ({ default: m.ProjectsView }))));
// Its picture cropper is a dependency no channel's first paint should carry.
const MemberNicknameDialog = lazy(lazyWithReload(() => import("@/concord/components/MemberNicknameDialog").then((m) => ({ default: m.MemberNicknameDialog }))));
const CreateEventDialog = lazy(lazyWithReload(() => import("@/components/dialogs/CreateEventDialog").then((m) => ({ default: m.CreateEventDialog }))));
const CommunityBlocked = lazy(lazyWithReload(() => import("@/concord/components/CommunityBlocked").then((m) => ({ default: m.CommunityBlocked }))));

const paneLoading = (
  <div className="flex justify-center py-8">
    <Loader2 className="size-5 animate-spin text-muted-foreground" />
  </div>
);

/** Stable empty replies array so a thread-less row keeps a constant prop. */
const EMPTY_REPLIES: ChatMsg[] = [];
const keyUndecryptedMessage = defineMessage({
  id: "concordPage.composer.keyUndecrypted",
  defaultMessage: "Your key to post here arrived, but your signer didn't decrypt it. Check that your signer is connected, on this account and allows decryption, then try again.",
});
/** What a hosted hook shows before its host first runs (see useHostedHook). */
const NO_UNREAD: { byChannel: Record<string, ConcordUnread> } = { byChannel: {} };
const noop = () => undefined;
const NO_MENTIONS_PANE: ReturnType<typeof useConcordMentions> = { mentions: [], isLoading: true, hasNew: false, markRead: noop, markAllRead: noop };
const NO_THREADS_PANE: ReturnType<typeof useConcordThreads> = { threads: [], isLoading: true, hasNew: false, markRead: noop, markAllRead: noop };
/** The composer's own message list: Concord passes mentions and authors separately. */
const NO_COMPOSER_MESSAGES: NostrRumor[] = [];
const NO_MEMBER_ACTIONS: MemberActionItem[] = [];

/** How near the top of "All messages" still counts as at it, letting newer messages in. */
const FEED_TOP_SLOP_PX = 48;

/** Shared empty feed, so a chat-presented channel keeps a stable reference. */
const NO_POSTS: ForumPost[] = [];

/** Community-wide panes outside Manage community; `banned` and `suspicious` open its Safety tab. */
type OtherPane = Exclude<Concord2Pane, ModerationPane | "banned" | "suspicious">;

/** One header for every Manage community section; the section is named on the page. */
const MANAGE_HEADER: { icon: LucideIcon; readonly label: string } = {
  icon: Settings,
  get label() {
    return t({ id: "concordPage.communityMenu.manage", defaultMessage: "Manage community" });
  },
};

/** Header names (formatted on read) for {@link OtherPane}s. */
const PANE_HEADERS: Record<
  OtherPane,
  { icon: LucideIcon; readonly label: string }
> = {
  manage: MANAGE_HEADER,
  all: {
    icon: Rss,
    get label() {
      return t({ id: "concordPage.pane.allMessages", defaultMessage: "All messages" });
    },
  },
  mentions: {
    icon: AtSign,
    get label() {
      return t({ id: "concordPage.pane.mentions", defaultMessage: "Mentions" });
    },
  },
  threads: {
    icon: MessagesSquare,
    get label() {
      return t({ id: "concordPage.pane.threads", defaultMessage: "Threads" });
    },
  },
  projects: {
    icon: FolderGit2,
    get label() {
      return t({ id: "concordPage.pane.projects", defaultMessage: "Projects" });
    },
  },
};

/** Stored in `collapsedChannelCategories` while the "Muted" group is OPEN (it starts folded). */
const MUTED_GROUP_OPEN = "\u0000muted-open";

function TitleAvatar({ icon, name }: { icon: ImagePointer | undefined; name: string | undefined }) {
  return <ChatHeaderAvatar src={useDecryptedImage(icon)} name={name} />;
}

function Banner({ banner }: { banner: ImagePointer | undefined }) {
  const url = useDecryptedImage(banner);
  const [open, setOpen] = useState(false);
  const intl = useIntl();
  if (!url) return null;
  return (
    <>
      <button
        type="button"
        className="size-full overflow-hidden cursor-zoom-in"
        aria-label={intl.formatMessage({ id: "concordPage.viewBanner", defaultMessage: "View banner" })}
        onClick={(e) => {
          // On a phone the banner sits inside the community menu's header button.
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <ThumbImg src={url} alt="" className="size-full object-cover" />
      </button>
      {open && <ImageLightbox src={url} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Concord inline-reply context: resolve the parent from the in-memory decoded set
 * (rumors aren't relay-fetchable). Clicking jumps to the parent.
 */
interface ChatMessage2Props {
  /** Channel route for "Copy message link" (see ChatMessage.permalink). */
  permalink?: ChatRoute;
  event: ChatMsg;
  /** The post's subject when this is a titled post (CORD-03 §3), shown as a heading. */
  title: string | undefined;
  reactions: MessageReactions;
  zaps: MessageZaps | undefined;
  onSendZap: ((target: ChatMsg, payment: ZapPayment) => Promise<void>) | undefined;
  onSendOnchainZap: ((target: ChatMsg, announcement: OnchainZapAnnouncement) => Promise<void>) | undefined;
  /** Poll tally + vote callback when this message is a poll (kind 1068). */
  poll: MessagePoll | undefined;
  /** Calendar event + RSVP state when this message is a calendar event (31922/31923). */
  calendar: MessageCalendar | undefined;
  /** This message's thread replies (stable ref from the transport), for the badge. */
  replies: ChatMsg[];
  continuation: boolean;
  canWrite: boolean;
  canReact: boolean;
  canModerate: boolean;
  everyoneMention: boolean;
  sendStatus: SendStatus | undefined;
  active: boolean;
  onToggleActive: (id: string) => void;
  onOpenThread: ((event: ChatMsg) => void) | undefined;
  onReply: ((event: ChatMsg) => void) | undefined;
  /**
   * The inline reply's parent id and resolved message, as plain values — a fresh
   * element per render would defeat `memo` for every reply row.
   */
  replyToId: string | undefined;
  replyParent: ChatMsg | undefined;
  onJumpToReply: (id: string) => void;
  onDelete: ((event: ChatMsg) => void) | undefined;
  /** Pins (CORD-04 §7) — both present only for PIN_MESSAGES holders. */
  isPinned: boolean;
  onTogglePin: ((event: ChatMsg) => void) | undefined;
  onRetry: ((event: ChatMsg) => void) | undefined;
  onDiscard: ((id: string) => void) | undefined;
  isEditing: boolean;
  onEdit: ((event: ChatMsg) => void) | undefined;
  onEditSubmit: ((event: ChatMsg, content: string, emoji: string[][]) => Promise<void>) | undefined;
  onEditCancel: () => void;
}

/** Memoized per-message binding. `onReply` quotes inline; `onOpenThread` opens the thread panel. */
const ConcordChatMessage = memo(function ConcordChatMessage({
  event,
  title,
  reactions,
  zaps,
  onSendZap,
  onSendOnchainZap,
  poll,
  calendar,
  replies,
  continuation,
  canWrite,
  canReact,
  canModerate,
  everyoneMention,
  sendStatus,
  active,
  onToggleActive,
  onOpenThread,
  onReply,
  replyToId,
  replyParent,
  onJumpToReply,
  onDelete,
  isPinned,
  onTogglePin,
  onRetry,
  onDiscard,
  isEditing,
  onEdit,
  onEditSubmit,
  onEditCancel,
  permalink,
}: ChatMessage2Props) {
  // Memoized: props of the memoized ChatMessage below.
  const threadInfo = useMemo(() => threadSummary(replies), [replies]);
  const excerpt = replyExcerptOf(event);
  const replyContext = useMemo(
    () => (replyToId ? <ReplyContext parentId={replyToId} parent={replyParent} excerpt={excerpt} onJump={onJumpToReply} /> : undefined),
    [replyToId, replyParent, excerpt, onJumpToReply],
  );
  // Concord messages are unsigned rumors with no relay-addressable id, so the
  // context menu offers "View event JSON" instead of ID/Ditto off-ramps.
  const rumor = event;
  // A titled post keeps its title in the timeline too.
  const heading = useMemo(
    () =>
      title ? (
        <div className="mb-0.5 flex items-start gap-1.5 text-chat font-semibold leading-snug">
          <MessageSquareText className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 break-words">{title}</span>
        </div>
      ) : undefined,
    [title],
  );
  return (
    <ChatMessage
      event={event}
      rumor={rumor}
      heading={heading}
      canWrite={canWrite}
      canReact={canReact}
      canModerate={canModerate}
      everyoneMention={everyoneMention}
      reactions={reactions}
      zapEnabled={Boolean(onSendZap)}
      zaps={zaps}
      onSendZap={onSendZap}
      onSendOnchainZap={onSendOnchainZap}
      poll={poll}
      calendar={calendar}
      sendStatus={sendStatus}
      continuation={continuation}
      active={active}
      onToggleActive={onToggleActive}
      replyCount={replies.length}
      threadParticipants={threadInfo.participants}
      lastReplyAt={threadInfo.lastReplyAt}
      onOpenThread={onOpenThread}
      onReply={onReply}
      replyContext={replyContext}
      onDelete={onDelete}
      isPinned={isPinned}
      // A poll is a row but no pin can carry it (CORD-04 §7).
      onTogglePin={canModerate && isPinnableKind(event.kind) ? onTogglePin : undefined}
      // Only a failed row gets Retry/Discard closures (keeps ChatMessage's memo).
      onRetry={sendStatus === "failed" && onRetry ? () => onRetry(event) : undefined}
      onDiscard={sendStatus === "failed" && onDiscard ? () => onDiscard(event.id) : undefined}
      isEditing={isEditing}
      onEdit={onEdit}
      onEditSubmit={onEditSubmit}
      onEditCancel={onEditCancel}
      permalink={permalink}
    />
  );
});

/**
 * Pinned footer for the Concord channel sidebar: the voice call-bar portal slot
 * (per rendered instance) above the account area, mirroring NIP-29's ChannelSidebar.
 */
function SidebarFooter() {
  const { user } = useCurrentUser();
  const { registerCallBarSlot } = useCall();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return registerCallBarSlot(el);
  }, [registerCallBarSlot]);
  return (
    <>
      <div ref={ref} className="empty:hidden shrink-0 pb-3" />
      {/* Ends on the composer's line: the same --bottom-chrome-pad on mobile. */}
      <div className="pb-[var(--bottom-chrome-pad)] sidebar:pb-[var(--safe-area-pad-bottom-tight)] shrink-0">
        {user ? (
          <div className="sidebar:pb-2">
            <AccountBar />
          </div>
        ) : (
          <div className="p-2 flex justify-center">
            <JoinButton className="w-full max-w-xs clip-corner-lg font-medium" />
          </div>
        )}
      </div>
    </>
  );
}

export const ChannelRow = memo(function ChannelRow({
  community,
  channel,
  active,
  inCall,
  me,
  unread,
  onSelect,
  onOpenChat,
  onJoinVoice,
  categories,
  onSetCategory,
  onNewCategory,
  onMove,
  onEdit,
  onPermissions,
  onDuplicate,
  voiceOnlyCalls,
}: {
  community: Community | undefined;
  channel: Channel;
  active: boolean;
  /** Whether the user's current call is THIS channel's voice room. */
  inCall: boolean;
  /** The viewer, to tell whether their own presence is off the SFU. */
  me?: string;
  unread?: ConcordUnread;
  onSelect: (channelIdHex: string) => void;
  /** Opens a voice channel's text chat without joining its call. */
  onOpenChat?: (channelIdHex: string) => void;
  onJoinVoice: (channel: Channel, broker: string | null) => void;
  /** Category names already in use, offered so near-duplicates aren't retyped. */
  categories?: string[];
  /** Undefined for a member without MANAGE_CHANNELS: no filing menu at all. */
  onSetCategory?: (channelIdHex: string, category: string | undefined) => void;
  /** Opens the naming prompt — a context menu is a poor place for a text field. */
  onNewCategory?: (channel: Channel) => void;
  /** Touch reordering: arms the row so the next drag on it moves it. */
  onMove?: (channelIdHex: string) => void;
  /** Opens the Channel editor; undefined without MANAGE_CHANNELS. */
  onEdit?: (channel: Channel) => void;
  /** The editor on its permissions (CORD-04 §8); undefined without MANAGE_ROLES on the vsk-13 Roster. */
  onPermissions?: (channel: Channel) => void;
  /** Asks for a name and makes a Channel like this one; undefined without MANAGE_CHANNELS. */
  onDuplicate?: (channel: Channel) => void;
  /** On ranked roles a row offers a call only for one running in a text Channel; a voice Channel joins on click. */
  voiceOnlyCalls?: boolean;
}) {
  // Every Channel is callable (CORD-07); presence drives the nested roster. The
  // broker is NOT resolved per row (one query observer per channel on every page
  // switch); `handleJoinVoice` resolves it lazily.
  const intl = useIntl();
  const fold = useVoicePresence(community, channel);
  // Only the call's own row subscribes: the sets change with every turn of who's talking.
  const voiceRoomPubkeys = useVoiceActivityField("voiceRoomPubkeys", inCall);
  const streamingPubkeys = useVoiceActivityField("streamingPubkeys", inCall);
  const speaking = useVoiceActivityField("speakingPubkeys", inCall);
  const mutedVoice = useVoiceActivityField("mutedPubkeys", inCall);
  const { isConcordChannelMuted } = useMutes();
  const { chosen, setLevel: setNotifLevel, muteUntil, setMute, unmute } = useNotifLevels();
  const notificationLevel = community
    ? chosen.concordChannelLevel("c2", community.idHex, channel.idHex)
    : "all";
  const scopeKey = community ? concordChannelScopeKey("c2", community.idHex, channel.idHex) : undefined;
  const muted = community
    ? isConcordChannelMuted("c2", community.idHex, channel.idHex)
    : false;
  // Members on another transport are in the call too (CORD-07 §4), just not one we can hear.
  const foldedParticipants = useMemo(
    () => [...fold.present.map((p) => p.author), ...fold.otherTransport.map((p) => p.author)],
    [fold],
  );
  // Raised hands come off the presence fold, visible even when not joined.
  const raisedVoice = useMemo(
    () => new Set(fold.present.filter((p) => p.hand).map((p) => p.author)),
    [fold],
  );
  // So a call being recorded, and who refuses, are both known before joining.
  const recordingVoice = useMemo(
    () => new Set(fold.present.filter((p) => p.recording).map((p) => p.author)),
    [fold],
  );
  const refusingVoice = useMemo(
    () => new Set(fold.present.filter((p) => p.noRecord).map((p) => p.author)),
    [fold],
  );
  // In the call, the live roster holds the LiveKit room and the peer-to-peer members we're linked to.
  // Our own presence off the SFU says this call reaches the SFU's members peer to peer.
  const voiceTransports = useMemo(() => {
    const live = inCall && voiceRoomPubkeys ? voiceRoomPubkeys : [];
    const offSfu = new Set(fold.otherTransport.map((p) => p.author));
    const selfOffSfu = inCall && me !== undefined && offSfu.has(me);
    return voiceRowTransports(fold, new Set(live), live.filter((pk) => !offSfu.has(pk)), selfOffSfu);
  }, [fold, inCall, voiceRoomPubkeys, me]);
  // A moderator acts on a call's participants from the roster too, joined or not (CORD-07 §7).
  const voiceMembers = useMemo(() => [...fold.present, ...fold.otherTransport], [fold]);
  const voiceActionsFor = useVoiceActionsFor(community, channel, voiceMembers);
  // Off the presence flags (CORD-07 §4) outside the call; a moderator's mute shows either way.
  // LiveKit's live state doesn't cover a member it can't see, so peer-to-peer ones always read presence.
  const rosterMuted = useMemo(() => {
    const out = new Set<string>(inCall ? mutedVoice ?? [] : []);
    for (const p of fold.present) {
      if (p.serverMuted || p.serverDeafened || (!inCall && (p.muted || p.deafened))) out.add(p.author);
    }
    for (const p of fold.otherTransport) {
      if (p.serverMuted || p.serverDeafened || p.muted || p.deafened) out.add(p.author);
    }
    return out;
  }, [fold, inCall, mutedVoice]);
  const rosterStreaming = useMemo(
    () => (inCall ? streamingPubkeys : new Set(fold.present.filter((p) => p.screen).map((p) => p.author))),
    [fold, inCall, streamingPubkeys],
  );
  // While in this call, LiveKit's live roster is authoritative (presence lags).
  const participants = useMemo(() => {
    if (!inCall || !voiceRoomPubkeys) return foldedParticipants;
    if (fold.otherTransport.length === 0) return voiceRoomPubkeys;
    return [...new Set([...voiceRoomPubkeys, ...fold.otherTransport.map((p) => p.author)])];
  }, [inCall, voiceRoomPubkeys, foldedParticipants, fold]);

  // Each member counts once, on the transport this client reaches them over.
  const [sfuCount, p2pCount] = useMemo(() => {
    let sfu = 0;
    for (const pk of participants) if (connectionOf(voiceTransports.get(pk) ?? "sfu") === "sfu") sfu++;
    return [sfu, participants.length - sfu];
  }, [participants, voiceTransports]);

  const hasUnread = Boolean(unread);
  const hasMention = Boolean(unread?.mention);
  const callable = channel.view !== "forum";
  const occupied = callable && participants.length > 0;
  // On ranked roles a voice Channel joins on click, so its row needs no button; a call
  // running in a text Channel still offers one.
  const offersCall = callable && (!voiceOnlyCalls || (occupied && channel.view !== "voice"));
  const callLabel = occupied
    ? intl.formatMessage({ id: "concordPage.channelRow.joinCall", defaultMessage: "Join call" })
    : intl.formatMessage({ id: "concordPage.channelRow.startCall", defaultMessage: "Start call" });
  const openChatLabel = intl.formatMessage({ id: "concordPage.channelRow.openChat", defaultMessage: "Open chat" });
  // A live call swaps the row's glyph for a speaker.
  return (
    <ContextMenu>
      <ContextMenuTrigger className="block">
        <div>
          <div
            className={cn(
              "group/row relative flex w-full items-center",
              !active && "hover:bg-foreground/5 clip-corner-lg",
              active && "clip-corner-lg bg-primary text-primary-foreground",
            )}
          >
            <button
              type="button"
              data-channel={channel.idHex}
              onClick={() => {
                onSelect(channel.idHex);
              }}
              className={cn(
                // Selected: filled primary with the house cut-corner chamfer (matches ChannelSidebar).
                "flex flex-1 min-w-0 items-center gap-2 px-2 py-1.5 touch:py-3 text-sm transition-colors text-left",
                !active && "text-muted-foreground group-hover/row:text-foreground",
                // Unread reads brighter + bold, except muted channels.
                !active && hasUnread && !muted && "text-foreground font-semibold",
                !active && muted && "opacity-60",
                active && "font-medium",
              )}
            >
              <ChannelGlyph
                isPrivate={channel.isPrivate}
                view={channel.view}
                occupied={occupied}
                className={cn("size-4 shrink-0", occupied && !active && "text-success")}
              />
              <span className="truncate flex-1 min-w-0">{channel.name}</span>
              {occupied && (
                <CallTransportCounts
                  sfu={sfuCount}
                  p2p={p2pCount}
                  className={cn(active && "[&>span]:text-primary-foreground")}
                />
              )}
              {inCall && <Headphones className={cn("size-3.5 shrink-0", !active && "text-success")} />}
              {hasMention ? (
                <span
                  className="shrink-0 flex items-center justify-center min-w-4 h-4 px-1 rounded-full bg-primary text-primary-foreground text-3xs font-bold leading-none"
                  aria-label={intl.formatMessage({ id: "concordPage.channelRow.mentioned", defaultMessage: "You were mentioned" })}
                >
                  @
                </span>
              ) : null}
            </button>
            {onOpenChat && channel.view === "voice" && !active && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenChat(channel.idHex);
                }}
                aria-label={openChatLabel}
                title={openChatLabel}
                className={cn(
                  "shrink-0 flex items-center justify-center size-8 mr-2 clip-corner transition-opacity",
                  "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 touch:opacity-100",
                  hasUnread && !muted && "opacity-100",
                  "text-muted-foreground hover:text-foreground hover:bg-foreground/10",
                )}
              >
                <MessageSquareText className="size-3.5" />
              </button>
            )}
            {offersCall && !inCall && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onJoinVoice(channel, null);
                }}
                aria-label={callLabel}
                title={callLabel}
                className={cn(
                  "shrink-0 flex items-center justify-center size-8 mr-2 clip-corner transition-opacity",
                  "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
                  // No hover on touch: hidden unless a call is live.
                  !occupied && "touch:hidden",
                  occupied && "opacity-100",
                  active
                    ? "text-primary-foreground hover:bg-primary-foreground/20"
                    : "text-muted-foreground hover:text-foreground hover:bg-foreground/10",
                  occupied && !active && "text-success",
                )}
              >
                <Phone className="size-3.5" />
              </button>
            )}
          </div>
          {occupied && (
            <VoiceModerationContext.Provider value={voiceActionsFor}>
              <VoiceParticipantList
                participants={participants}
                speaking={speaking}
                muted={rosterMuted}
                streaming={rosterStreaming}
                canWatch={inCall}
                raised={raisedVoice}
                recording={recordingVoice}
                refusing={refusingVoice}
                transports={voiceTransports}
              />
            </VoiceModerationContext.Provider>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="min-w-52"
        sheetIdentity={{
          lead: (
            <MenuSheetTile>
              <ChannelGlyph isPrivate={channel.isPrivate} view={channel.view} className="size-5" />
            </MenuSheetTile>
          ),
          title: channel.name,
          sub: channel.category,
        }}
      >
        {onMove && (
          <ContextMenuItem onSelect={() => onMove(channel.idHex)}>
            <GripVertical className="mr-2 size-4" />
            <FormattedMessage id="concordPage.channelRow.move" defaultMessage="Move" />
          </ContextMenuItem>
        )}
        {scopeKey && (
          <NotifLevelMenu
            label={intl.formatMessage({ id: "concordPage.channelRow.notifications", defaultMessage: "Channel notifications" })}
            level={notificationLevel}
            onChange={(lvl) => setNotifLevel(scopeKey, lvl)}
            mute={{
              until: muteUntil(scopeKey),
              onMute: (until) => setMute(scopeKey, until),
              onUnmute: () => unmute(scopeKey),
            }}
          />
        )}
        {onEdit && (
          <ContextMenuItem onSelect={() => onEdit(channel)}>
            <Pencil className="mr-2 size-4" />
            <FormattedMessage id="concordPage.channelRow.edit" defaultMessage="Edit channel" />
          </ContextMenuItem>
        )}
        {onPermissions && (
          <ContextMenuItem onSelect={() => onPermissions(channel)}>
            <KeyRound className="mr-2 size-4" />
            <FormattedMessage id="channelPermissions.title" defaultMessage="Permissions" />
          </ContextMenuItem>
        )}
        {onDuplicate && (
          <ContextMenuItem onSelect={() => onDuplicate(channel)}>
            <Copy className="mr-2 size-4" />
            <FormattedMessage id="concordPage.channelRow.duplicate" defaultMessage="Duplicate channel" />
          </ContextMenuItem>
        )}
        {onSetCategory && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <Folder className="size-4" />
              <FormattedMessage id="concordPage.channelRow.moveToCategory" defaultMessage="Move to category" />
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="min-w-52">
              {(categories ?? []).map((name) => (
                <ContextMenuItem
                  key={name}
                  disabled={categoryKey(name) === categoryKey(channel.category ?? "")}
                  onSelect={() => onSetCategory(channel.idHex, name)}
                >
                  <Folder className="mr-2 size-4" />
                  <span className="truncate">{name}</span>
                </ContextMenuItem>
              ))}
              {(categories ?? []).length > 0 && <ContextMenuSeparator />}
              <ContextMenuItem onSelect={() => onNewCategory?.(channel)}>
                <Plus className="mr-2 size-4" />
                <FormattedMessage id="concordPage.channelRow.newCategory" defaultMessage="New category…" />
              </ContextMenuItem>
              {channel.category && (
                <ContextMenuItem onSelect={() => onSetCategory(channel.idHex, undefined)}>
                  <X className="mr-2 size-4" />
                  <FormattedMessage id="concordPage.channelRow.removeFromCategory" defaultMessage="Remove from category" />
                </ContextMenuItem>
              )}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
});

/**
 * Community-wide "@ Mentions" pane: cached messages p-tagging the user across
 * channels, newest first, grouped by channel; click jumps to the message. Read-only.
 */
function MentionsView({
  channels,
  mentions,
  isLoading,
  onJump,
  mentionsEveryone,
}: {
  channels: Channel[];
  mentions: ChatMsg[];
  isLoading: boolean;
  onJump: (channelIdHex: string, message: ChatMsg) => void;
  mentionsEveryone: (message: ChatMsg) => boolean;
}) {
  const nameByChannel = useMemo(() => {
    const m = new Map<string, Channel>();
    for (const c of channels) m.set(c.idHex, c);
    return m;
  }, [channels]);
  const intl = useIntl();

  if (mentions.length === 0) {
    return (
      <p className="px-2 py-8 text-center text-sm text-muted-foreground">
        {isLoading
          ? intl.formatMessage({ id: "concordPage.mentions.loading", defaultMessage: "Loading mentions…" })
          : intl.formatMessage({ id: "concordPage.mentions.empty", defaultMessage: "No mentions yet. When someone @-mentions you, it'll show up here." })}
      </p>
    );
  }

  return (
    <UndividedRowsContext.Provider value>
    <div className="flex flex-col py-2 px-2">
      {mentions.map((msg) => {
        const channelIdHex = msg.tags.find((t) => t[0] === "channel")?.[1] ?? "";
        const ch = nameByChannel.get(channelIdHex);
        return (
          <div key={msg.id} className="pb-1">
            <div className="flex items-center gap-1 px-3 pt-2 pb-0.5 text-xs font-medium text-muted-foreground">
              <ChannelGlyph isPrivate={ch?.isPrivate} view={ch?.view} className="size-3 shrink-0" />
              <span className="truncate">{ch?.name ?? intl.formatMessage({ id: "concordPage.unknownChannel", defaultMessage: "unknown channel" })}</span>
            </div>
            <AggregateMessage
              event={msg}
              everyoneMention={mentionsEveryone(msg)}
              onJump={ch ? () => onJump(channelIdHex, msg) : undefined}
            />
          </div>
        );
      })}
    </div>
    </UndividedRowsContext.Provider>
  );
}

/**
 * A read-only row in a community-wide pane (Mentions, All messages). The row
 * jumps to the message; inner ChatMessage controls stop propagation.
 */
const AggregateMessage = memo(function AggregateMessage({
  event,
  onJump,
  everyoneMention = false,
}: {
  event: ChatMsg;
  onJump?: () => void;
  everyoneMention?: boolean;
}) {
  // `ChatMsg` is already signature-less, so the message IS the rumor.
  const rumor = event;
  const intl = useIntl();
  // Hover tint is a clipped `::before`: clipping the wrapper would slice off
  // ChatMessage's toolbar, which floats above the row.
  return (
    <div
      role={onJump ? "button" : undefined}
      tabIndex={onJump ? 0 : undefined}
      onClick={onJump ? () => onJump() : undefined}
      onKeyDown={
        onJump
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onJump();
              }
            }
          : undefined
      }
      className={cn(
        "relative isolate",
        onJump &&
          "cursor-pointer before:absolute before:inset-0 before:-z-10 before:clip-corner-lg before:transition-colors before:content-[''] hover:before:bg-foreground/5",
      )}
      aria-label={onJump ? intl.formatMessage({ id: "concordPage.aggregate.jump", defaultMessage: "Jump to this message" }) : undefined}
    >
      <ChatMessage event={event} rumor={rumor} canWrite={false} canModerate={false} everyoneMention={everyoneMention} />
    </div>
  );
});

/**
 * Community-wide "All messages" pane: every channel merged newest first, with day
 * dividers and a channel label on each change (restated after a day divider).
 * Rows jump to the message. `hasMore` is the completeness watermark (see
 * {@link useCommunityFeed}).
 */
function AllMessagesView({
  channels,
  messages,
  isLoading,
  hasMore,
  isLoadingOlder,
  onLoadOlder,
  onJump,
  mentionsEveryone,
  onMarkAllRead,
}: {
  channels: Channel[];
  messages: ChatMsg[];
  isLoading: boolean;
  hasMore: boolean;
  isLoadingOlder: boolean;
  onLoadOlder: () => void;
  onJump: (channelIdHex: string, message: ChatMsg) => void;
  mentionsEveryone: (message: ChatMsg) => boolean;
  /** Set while any channel has unread messages. */
  onMarkAllRead?: () => void;
}) {
  const channelById = useMemo(() => {
    const m = new Map<string, Channel>();
    for (const c of channels) m.set(c.idHex, c);
    return m;
  }, [channels]);

  const rows = useMemo(() => {
    let prevDay: number | undefined;
    let prevChannel: string | undefined;
    return messages.map((msg) => {
      const channelIdHex = msg.tags.find((t) => t[0] === "channel")?.[1] ?? "";
      const newDay = prevDay === undefined || !isSameDay(prevDay, msg.created_at);
      const newChannel = newDay || channelIdHex !== prevChannel;
      prevDay = msg.created_at;
      prevChannel = channelIdHex;
      return { msg, channelIdHex, newDay, newChannel };
    });
  }, [messages]);
  const intl = useIntl();

  if (messages.length === 0) {
    return (
      <p className="px-2 py-8 text-center text-sm text-muted-foreground">
        {isLoading
          ? intl.formatMessage({ id: "concordPage.allMessages.loading", defaultMessage: "Loading messages…" })
          : intl.formatMessage({ id: "concordPage.allMessages.empty", defaultMessage: "No messages yet. Every channel's messages will show up here together." })}
      </p>
    );
  }

  return (
    <div className="flex flex-col py-2 px-2">
      {onMarkAllRead ? (
        <div className="flex justify-end px-1 pb-1">
          <Button variant="secondary" size="sm" className="clip-corner-lg" onClick={onMarkAllRead}>
            <CheckCheck className="size-4" />
            {intl.formatMessage({ id: "concordPage.communityMenu.markAllRead", defaultMessage: "Mark all as read" })}
          </Button>
        </div>
      ) : null}
      {rows.map(({ msg, channelIdHex, newDay, newChannel }) => {
        const ch = channelById.get(channelIdHex);
        return (
          <div key={msg.id} className="pb-1">
            {newDay ? <DateSeparator ts={msg.created_at} /> : null}
            {newChannel ? (
              <div className="flex items-center gap-1 px-3 pt-2 pb-0.5 text-xs font-medium text-muted-foreground">
                <ChannelGlyph isPrivate={ch?.isPrivate} view={ch?.view} className="size-3 shrink-0" />
                <span className="truncate">{ch?.name ?? intl.formatMessage({ id: "concordPage.unknownChannel", defaultMessage: "unknown channel" })}</span>
              </div>
            ) : null}
            <AggregateMessage
              event={msg}
              everyoneMention={mentionsEveryone(msg)}
              onJump={ch ? () => onJump(channelIdHex, msg) : undefined}
            />
          </div>
        );
      })}
      {hasMore ? (
        <div className="flex justify-center py-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={onLoadOlder}
            disabled={isLoadingOlder}
            className="text-muted-foreground"
          >
            {isLoadingOlder ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" />
                <FormattedMessage {...common.loading} />
              </>
            ) : (
              <FormattedMessage id="concordPage.allMessages.loadOlder" defaultMessage="Load older messages" />
            )}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Community-wide "Threads" pane: threads the user participated in, newest reply
 * first; clicking opens the thread panel. Unread rows light up.
 */
function ThreadsView({
  channels,
  threads,
  isLoading,
  onOpen,
  mentionsEveryone,
}: {
  channels: Channel[];
  threads: ConcordThread[];
  isLoading: boolean;
  onOpen: (thread: ConcordThread) => void;
  mentionsEveryone: (message: ChatMsg) => boolean;
}) {
  const nameByChannel = useMemo(() => {
    const m = new Map<string, Channel>();
    for (const c of channels) m.set(c.idHex, c);
    return m;
  }, [channels]);
  const intl = useIntl();

  if (threads.length === 0) {
    return (
      <p className="px-2 py-8 text-center text-sm text-muted-foreground">
        {isLoading
          ? intl.formatMessage({ id: "concordPage.threads.loading", defaultMessage: "Loading threads…" })
          : intl.formatMessage({ id: "concordPage.threads.empty", defaultMessage: "No threads yet. Threads you start or reply in will show up here." })}
      </p>
    );
  }

  return (
    <UndividedRowsContext.Provider value>
    <div className="flex flex-col py-2 px-2">
      {threads.map((t) => {
        const ch = nameByChannel.get(t.channelIdHex);
        return (
          <div key={t.root.id} className="pb-1">
            <div className="flex items-center gap-1 px-3 pt-2 pb-0.5 text-xs font-medium text-muted-foreground">
              <ChannelGlyph isPrivate={ch?.isPrivate} view={ch?.view} className="size-3 shrink-0" />
              <span className="truncate">{ch?.name ?? intl.formatMessage({ id: "concordPage.unknownChannel", defaultMessage: "unknown channel" })}</span>
              {t.hasNew ? (
                <span
                  className="ml-1 shrink-0 size-1.5 rounded-full bg-primary"
                  aria-label={intl.formatMessage({ id: "concordPage.threads.newReplies", defaultMessage: "New replies" })}
                />
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onOpen(t)}
              className={cn(
                "block w-full text-left clip-corner-lg cursor-pointer hover:bg-foreground/5 transition-colors",
                t.hasNew && "bg-primary/5",
              )}
              aria-label={intl.formatMessage({ id: "concordPage.threads.open", defaultMessage: "Open thread" })}
            >
              <ThreadRootPreview event={t.root} everyoneMention={mentionsEveryone(t.root)} />
              <div className="flex items-center gap-2 pl-[3.875rem] pr-3 pb-1.5 -mt-1">
                <ThreadReplyAvatars pubkeys={t.participants} />
                <span
                  className={cn(
                    "text-xs font-medium",
                    t.hasNew ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  <FormattedMessage
                    id="concordPage.threads.replyCount"
                    defaultMessage="{count, plural, one {# reply} other {# replies}}"
                    values={{ count: t.replyCount }}
                  />
                </span>
                <span className="text-xs text-muted-foreground">· {shortTimeAgo(t.lastReplyAt)}</span>
              </div>
            </button>
          </div>
        );
      })}
    </div>
    </UndividedRowsContext.Provider>
  );
}

/** The thread root message, read-only (its click is handled by the row wrapper). */
const ThreadRootPreview = memo(function ThreadRootPreview({ event, everyoneMention = false }: { event: ChatMsg; everyoneMention?: boolean }) {
  // `ChatMsg` is already signature-less, so the message IS the rumor.
  const rumor = event;
  return (
    <div className="pointer-events-none">
      <ChatMessage event={event} rumor={rumor} canWrite={false} canModerate={false} everyoneMention={everyoneMention} />
    </div>
  );
});

/** A small newest-first avatar stack of the thread's repliers. */
function ThreadReplyAvatars({ pubkeys }: { pubkeys: string[] }) {
  const shown = pubkeys.slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <div className="flex -space-x-1.5">
      {shown.map((pk) => (
        <ThreadReplyAvatar key={pk} pubkey={pk} />
      ))}
    </div>
  );
}

function ThreadReplyAvatar({ pubkey }: { pubkey: string }) {
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const name = metadata?.name ?? pubkey.slice(0, 8);
  return (
    <span className="flex rounded-full" title={name}>
      <UserAvatar
        pubkey={pubkey}
        metadata={metadata}
        imeta={author.data?.imeta?.picture}
        name={name}
        className="size-5 ring-2 ring-chrome"
        fallbackClassName="text-monogram font-semibold uppercase"
        frame={false}
      />
    </span>
  );
}

/** A disappearing-messages timer change (CORD-08 §4), rendered as a centered notice. */
function TimerNotice({ author, seconds, self }: { author: string; seconds: number; self: string | undefined }) {
  const a = useAuthor(author);
  const name = a.data?.metadata?.name ?? author.slice(0, 8);
  // `communityTimerNotice` formats through `t()`; the hook re-renders on a language switch.
  useIntl();
  return (
    <div className="flex items-center justify-center gap-1.5 px-4 py-1.5 select-none" role="status">
      <Timer className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
      <span className="text-2xs text-muted-foreground/80 text-center">
        {communityTimerNotice(seconds, author === self, name)}
      </span>
    </div>
  );
}

/** Where banned members' posts were (CORD-04 §4): a count, never their names or content. */
const BannedHiddenNotice = memo(function BannedHiddenNotice({ count, authors }: { count: number; authors: number }) {
  return (
    <div className="flex items-center justify-center gap-1.5 px-4 py-1.5 select-none" role="status">
      <Ban className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
      <span className="text-2xs text-muted-foreground/80 text-center">
        <FormattedMessage
          id="concordPage.bannedHidden"
          defaultMessage="{count, plural, one {# message from a banned member is hidden} other {# messages from {authors, plural, one {a banned member} other {# banned members}} are hidden}}"
          values={{ count, authors }}
        />
      </span>
    </div>
  );
});

const NO_JOIN_ENTRIES: MemberJoinedTimelineEntry[] = [];

/**
 * A Concord community (CORD-01..06) at `/c/:communityId`, or
 * {@link CommunityBlocked} for one on the blocklist, checked before the
 * community page mounts so none of its hooks read, sync or announce anything.
 */
/** No extra link signers: the community menu reads only its registry's. */
const NO_SIGNERS: string[] = [];

export function ConcordPage() {
  const { pathname } = useLocation();
  const isBlocked = useIsBlocked();
  const route = parseChatRoute(pathname);
  const communityId = route?.kind === "concord" ? route.communityId : undefined;
  if (communityId && isBlocked(communityId)) return <Suspense fallback={null}><CommunityBlocked /></Suspense>;
  // One mount per community: a reused page kept every earlier render's scope alive through its
  // memoized callbacks, a chain that grew by a link each hop.
  return <ConcordCommunityPage key={communityId} />;
}

/**
 * A Concord community rehydrated from the Community List and rendered through
 * the same chat components as NIP-29/DMs.
 */
/**
 * The open community's watchers: effects whose results the page never reads. Apart
 * from the page so a channel switch, which re-renders the page several times,
 * doesn't re-run them. Each is mounted ONCE, here.
 */
const CommunityWatchers = memo(function CommunityWatchers({
  baseCommunity,
  community,
  onSelfRemoved,
}: {
  baseCommunity: Community | undefined;
  /** With the folded name. */
  community: Community | undefined;
  onSelfRemoved: () => void;
}) {
  // Key rotations (CORD-06) run in CommunityDuties for every community; the open one polls too.
  useRekeyFocus(baseCommunity?.idHex);
  // Adopt a staff write key delivered in my Grant (CORD-04 §3).
  useStaffKeyWatch(baseCommunity);
  // Keep our live invite links vending the current epoch (CORD-05 §2).
  useLinkRefreshWatch(baseCommunity);
  // Follow the fold's relay list (CORD-02 §6).
  useRelayFollow(baseCommunity);
  // Stripped CREATE_INVITE → tombstone my own live links (only my signer_sk can).
  useLinkAuthorityWatch(baseCommunity);
  // Keep my live links' bundles vending current metadata + epoch.
  useLinkFreshnessWatch(baseCommunity);
  // Durable read-cut: finish a rotating ban dropped by a relay outage.
  useReadCutRetry(baseCommunity);
  // An interrupted Refounding of mine: finished at its own epoch.
  useRefoundResume(baseCommunity);
  // A Join lost in transit, or a Refounding that omitted this member, is restored once (CORD-02 §5).
  useRestoreJoin(community);
  // Compliant self-removal (CORD-04 §4/§6): tear down locally and route home.
  useSelfRemove(baseCommunity, onSelfRemoved);
  // Each member carries their own Nickname across a Refounding (CORD-04 §10).
  useCarryMyNickname(community);
  return null;
});

function ConcordCommunityPage() {
  // Parsed via `parseChatRoute` (panes are static segments with no params), the
  // same parse the builder and notifications use.
  const location = useLocation();
  const navigationType = useNavigationType();
  const intl = useIntl();
  const { pathname } = location;
  const route = useMemo(() => {
    const parsed = parseChatRoute(pathname);
    return parsed?.kind === "concord" ? parsed : undefined;
  }, [pathname]);
  const communityId = route?.communityId;
  const routeChannelId = route?.channelId;
  const routePane = route?.pane;
  const { user: signedIn } = useCurrentUser();
  // A preview acts as nobody: every write, read stamp and call below is gated on `user`.
  const previewing = useIsPreviewOnly(communityId);
  const user = previewing ? undefined : signedIn;
  useEffect(() => (previewing && communityId ? holdCommunityPreview(communityId) : undefined), [previewing, communityId]);
  // Stable across navigations: it's passed to every message row, and
  // `useNavigate` changes identity per location.
  const navigateTo = useStableNavigate();
  const isTouchDevice = useIsTouch();
  // Covered by Settings: read stamps below wait until it closes.
  const covered = usePageCovered();
  const composerBoundsRef = useRef<HTMLElement | null>(null);
  const { config, updateConfig } = useAppContext();
  const { mutedUntil, isConcordChannelMuted, mute, unmute } = useMutes();
  const lastChannelKey = communityId ? `c2:${communityId}` : "";

  // Navigating in makes this community "live" for the session (see wire/activation).
  useEffect(() => {
    if (communityId) activateScope(concordScope(communityId));
  }, [communityId]);

  const baseCommunity = useCommunity(communityId);
  // What the member duties (rekey, recovery, the Guestbook Join) run for: none in a preview.
  const memberCommunity = previewing ? undefined : baseCommunity;
  const { data: folded } = useControlFold(baseCommunity);
  // What `useSendMessage` stamps messages with, so their attachments can expire alongside.
  const messageTimer = messageExpirationOf(folded?.metadata);
  const resolveMessageTimer = useCallback(async () => messageTimer, [messageTimer]);
  // Keyed on the name alone, so a fold that changes nothing else keeps every row's `community` prop.
  const foldedName = folded?.metadata?.name;
  const community = useMemo<Community | undefined>(() => {
    if (!baseCommunity) return undefined;
    if (foldedName === undefined) return baseCommunity;
    return { ...baseCommunity, name: foldedName || baseCommunity.name };
  }, [baseCommunity, foldedName]);
  const channels = useChannels(baseCommunity);
  // Serial gate before the timeline: rehydrate → fold control plane → Channel
  // exists. Each step gets a profiling milestone.
  usePerfMilestone("page.community resolved", Boolean(baseCommunity));
  usePerfMilestone("page.control folded", Boolean(folded));
  usePerfMilestone("page.channels resolved", channels.length > 0);
  // Channel skeletons only after a delay (cache hits would flash them), and until
  // the control fold resolves — before that the list holds only the bundle's
  // private channels.
  const showChannelSkeleton = useDelayedFlag(!community || !folded || channels.length === 0);

  /**
   * Optimistic arrangement from a drop the fold hasn't confirmed yet (one signed
   * edition per moved channel), re-sorted like `channelsView`. Dropped when the
   * fold agrees or the publish fails.
   */
  const [pendingArrangement, setPendingArrangement] = useState<PendingArrangement | null>(null);

  /** On the vsk-13 Roster a drop names Categories by id (CORD-03 §4); this reads one back. */
  const rankedNames = useMemo(
    () => {
      if (!folded?.rankedRoster) return undefined;
      const names = new Map(categoryOrder(folded).map((c) => [c.idHex, c.name || c.idHex.slice(0, 8)]));
      return (id: string) => names.get(id);
    },
    [folded],
  );
  const arrangedChannels = useMemo(
    () => applyArrangement(channels, pendingArrangement, rankedNames),
    [channels, pendingArrangement, rankedNames],
  );

  // Release the overlay once the fold agrees, so it never masks later changes.
  useEffect(() => {
    if (pendingArrangement && arrangementSettled(channels, pendingArrangement, Boolean(rankedNames))) {
      setPendingArrangement(null);
    }
  }, [channels, pendingArrangement, rankedNames]);

  // Categories derive from visible channels only (see channelCategory.ts).
  const { uncategorized: uncategorizedChannels, categories: channelCategories } = useMemo(() => {
    const grouped = groupChannelsByCategory(arrangedChannels, (c) => c.category);
    if (!folded?.rankedRoster) return grouped;
    // An empty Category shows only to who can file into it: a sealed Private Channel's
    // category is inside its seal (CORD-03 §2), so "holds nothing" can't be told from "holds what you can't see".
    const manager = Boolean(user && isAuthorized(folded.roster, user.pubkey, folded.ownerHex, Permissions.MANAGE_CHANNELS));
    return { ...grouped, categories: withRankedCategories(grouped.categories, categoryOrder(folded), () => manager) };
  }, [arrangedChannels, folded, user]);

  // A vsk-13 Category stands on its own (CORD-03 §4), so an empty one is offered too.
  const categoryNamesNow = folded?.rankedRoster ? categoryOrder(folded).map((c) => c.name) : categoryNames(arrangedChannels, (c) => c.category);
  // The same names keep the same array, so the memoized rows it's handed to skip.
  const categoryKey = categoryNamesNow.join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const categoryPicklist = useMemo(() => categoryNamesNow, [categoryKey]);

  /**
   * The sidebar's rendered sequence, flattened. Drop indices index into THIS
   * (channelArrangement.ts).
   */
  const renderedChannels = useMemo(
    () => [...uncategorizedChannels, ...channelCategories.flatMap((group) => group.channels)],
    [uncategorizedChannels, channelCategories],
  );
  const renderedIndexOf = useMemo(
    () => new Map(renderedChannels.map((c, index) => [c.idHex, index])),
    [renderedChannels],
  );
  /** Where a drop into an empty Category lands in the flattened order. */
  const emptyIndexOf = useMemo(() => {
    const out = new Map<string, number>();
    let at = uncategorizedChannels.length;
    for (const g of channelCategories) {
      if (g.channels.length === 0) out.set(g.key, at);
      at += g.channels.length;
    }
    return out;
  }, [uncategorizedChannels, channelCategories]);

  // Three or more muted channels fold into a trailing "Muted" group, a local view
  // only: the arrangement (and so every drop index) stays the real one.
  const mutedChannelIds = useMemo(() => {
    const idHex = community?.idHex;
    if (!idHex) return new Set<string>();
    return mutedGroupIds(arrangedChannels, (channelIdHex) => isConcordChannelMuted("c2", idHex, channelIdHex));
  }, [arrangedChannels, community?.idHex, isConcordChannelMuted]);

  const collapsedCategories = useMemo(
    () => new Set(config.collapsedChannelCategories[community?.idHex ?? ""] ?? []),
    [config.collapsedChannelCategories, community?.idHex],
  );

  const toggleCategory = useCallback(
    (key: string) => {
      const idHex = community?.idHex;
      if (!idHex) return;
      updateConfig((current) => {
        const collapsed = new Set(current.collapsedChannelCategories[idHex] ?? []);
        if (collapsed.has(key)) collapsed.delete(key);
        else collapsed.add(key);
        const next = { ...current.collapsedChannelCategories };
        if (collapsed.size > 0) next[idHex] = [...collapsed];
        else delete next[idHex];
        return { ...current, collapsedChannelCategories: next };
      });
    },
    [community?.idHex, updateConfig],
  );

  const gitAttachmentsByChannel = useMemo(() => new Map(channels.map((candidate) => [
    candidate.idHex,
    channelGitRepositoryAttachments(folded?.channels.get(candidate.idHex)?.metadata ?? { name: candidate.name, private: candidate.isPrivate }),
  ])), [channels, folded]);
  const communityGitActivity = useCommunityGitActivity(gitAttachmentsByChannel);
  const hasProjects = useMemo(
    () => [...gitAttachmentsByChannel.values()].some((list) => list.some((attachment) => attachment.detachedAt === undefined)),
    [gitAttachmentsByChannel],
  );
  // Per-channel unread badges from the local rumor cache. `active`: the open
  // community is the one mount that resolves moderation over the network.
  // Hosted (useHostedHook): its rumor re-reads and read stamps move with every message,
  // while the badges themselves rarely do.
  function useUnreadBadges() {
    return { byChannel: useConcordUnread(community, channels, communityGitActivity.byChannel, true).byChannel };
  }
  const [{ byChannel: unreadByChannel }, unreadHost] = useHostedHook(useUnreadBadges, NO_UNREAD);
  const { markRead: markReadKey } = useReadStateActions();
  const markChannelRead = useCallback((channelIdHex: string, timestamp: number) => {
    if (timestamp > 0) markReadKey(concordReadKey(channelIdHex), timestamp);
  }, [markReadKey]);

  // "Mark all as read" (stamps are monotonic, so read channels no-op).
  const markAllChannelsRead = useCallback(() => {
    for (const [idHex, unread] of Object.entries(unreadByChannel)) {
      markChannelRead(idHex, unread.latest);
    }
  }, [unreadByChannel, markChannelRead]);

  // "@ Mentions" from the local cache, with its OWN read state so opening the tab
  // clears it.
  // Hosted: a re-scan per burst of messages usually finds the same mentions.
  function useMentionsPane() {
    return useConcordMentions(community, channels, true);
  }
  const [{
    mentions,
    isLoading: mentionsLoading,
    hasNew: hasUnreadMention,
    markRead: markMentionsRead,
    markAllRead: markAllMentionsRead,
  }, mentionsHost] = useHostedHook(useMentionsPane, NO_MENTIONS_PANE);

  // "All messages" reads the store only while open (see `useCommunityFeed`).
  const feed = useCommunityFeed(community, channels, routePane === "all");
  const { setAtTop: setFeedAtTop, showNewest: showFeedNewest } = feed;
  const onFeedScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    setFeedAtTop(e.currentTarget.scrollTop <= FEED_TOP_SLOP_PX);
  }, [setFeedAtTop]);
  // Everything held back below is read now, so the newest may surface.
  const markFeedRead = useCallback(() => {
    markAllChannelsRead();
    showFeedNewest();
  }, [markAllChannelsRead, showFeedNewest]);

  // "Threads" the user participated in; opening the pane marks them read.
  // Hosted, as mentions.
  function useThreadsPane() {
    return useConcordThreads(community, channels, true);
  }
  const [{
    threads,
    isLoading: threadsLoading,
    hasNew: hasNewThreadReplies,
    markRead: markThreadRead,
    markAllRead: markAllThreadsRead,
  }, threadsHost] = useHostedHook(useThreadsPane, NO_THREADS_PANE);

  // NIP-42 auth as per-channel stream keys (plane keys are registered in MainLayout).
  useRegisterChannelStreamKeys(communityId);

  // Base-rekey rotations. `stranded`: a stale invite left us on a superseded epoch.
  const stranded = useRekeyStranded(memberCommunity?.idHex);
  // The open community's background watchers are `CommunityWatchers`; key, history and
  // writer collection and the duties run app-wide (`CommunityDuties`).
  // Stranded self-heal: re-resolve our invite link until its bundle is refreshed.
  const { canRecover, checking: recoveryChecking, checkNow: recoveryCheckNow } = useStrandedRecovery(memberCommunity, stranded);

  // Kicked/banned: stays on the rail but read-only; clears if re-included.
  const excluded = useIsExcluded(communityId);

  // Desktop falls back to the persisted last-open channel when the route doesn't
  // name one: knowing the id at first render lets the timeline snapshot paint
  // before the control fold resolves. Mobile picks none, leaving the channel list up.
  const autoSelectChannel = useIsDesktop();
  const lastChannels = useLastChannels();
  const channelIdHex =
    routeChannelId ??
    (autoSelectChannel && lastChannelKey ? lastChannels[lastChannelKey] || null : null);
  // Closed from the header or Esc (remembered as ""): a bare `/c/<id>` then opens no channel.
  const channelClosed =
    autoSelectChannel && !routeChannelId && !routePane && Boolean(lastChannelKey) && lastChannels[lastChannelKey] === "";
  const view: "channel" | Concord2Pane = routePane ?? "channel";
  const managedPane = managedPaneOf(view);
  const [settingsTab, setSettingsTab] = useState<CommunitySettingsTab>("overview");
  const paneHeader =
    view === "channel" ? null : managedPane ? MANAGE_HEADER : PANE_HEADERS[view as OtherPane];
  const selectChannel = useCallback(
    (idHex: string) => {
      if (!communityId) return;
      const to = chatRoute({ kind: "concord", communityId, channelId: idHex });
      // Reopening the channel already behind the list mustn't stack a duplicate history entry.
      navigateTo(to, { replace: to === window.location.pathname });
    },
    [communityId, navigateTo],
  );
  const selectPane = useCallback(
    (pane: Concord2Pane) => {
      if (!communityId) return;
      navigateTo(chatRoute({ kind: "concord", communityId, pane }));
    },
    [communityId, navigateTo],
  );
  // Projects data loads lazily (tab opened, or a ticket conversation opens).
  const [projectsTouched, setProjectsTouched] = useState(false);
  const [openTicket, setOpenTicket] = useState<GitTicket | undefined>();
  const [ticketExpanded, setTicketExpanded] = useState(false);
  // The ticket and a chat thread share the right-hand slot; opening one closes the other.
  const closeThreadRef = useRef<() => void>(() => {});
  // Close the ticket panel on community/channel/pane change during render. Uses
  // the ROUTE's channel, since the persisted fallback lags a switch.
  const ticketContextKey = `${communityId ?? ""}|${routeChannelId ?? ""}|${view}`;
  const [ticketContext, setTicketContext] = useState(ticketContextKey);
  if (ticketContext !== ticketContextKey) {
    setTicketContext(ticketContextKey);
    setOpenTicket(undefined);
  }
  const channelNameById = useMemo(() => new Map(channels.map((c) => [c.idHex, c.name])), [channels]);
  const projects = useGitProjects(gitAttachmentsByChannel, channelNameById, projectsTouched || Boolean(openTicket));
  // Kind-1111 replies only render in a thread panel, hence `/t/<root>/m/<id>`.
  const jumpToMention = useCallback(
    (channelIdHex: string, message: ChatMsg) => {
      if (!communityId) return;
      navigateTo(chatRoute({
        kind: "concord",
        communityId,
        channelId: channelIdHex,
        threadRoot: replyTargetOf(message),
        messageId: message.id,
      }));
      setChannelsOpen(false);
    },
    [communityId, navigateTo],
  );
  // Opening a thread from the Threads tab marks it read and drops its highlight.
  const openThreadFromList = useCallback(
    (thread: ConcordThread) => {
      markThreadRead(thread.root.id, thread.lastReplyAt);
      setFreshThreadIds((prev) => {
        if (!prev.has(thread.root.id)) return prev;
        const next = new Set(prev);
        next.delete(thread.root.id);
        return next;
      });
      if (!communityId) return;
      navigateTo(
        chatRoute({
          kind: "concord",
          communityId,
          channelId: thread.channelIdHex,
          threadRoot: thread.root.id,
        }),
      );
      setChannelsOpen(false);
    },
    [communityId, navigateTo, markThreadRead],
  );

  // A visible Mentions pane counts as reading it (newest-first list), advancing
  // the stamp as mentions land. Visibility-gated.
  useEffect(() => {
    if (view !== "mentions" || !user || !hasUnreadMention || covered) return;
    const stamp = () => {
      if (document.visibilityState === "visible") markAllMentionsRead();
    };
    stamp();
    document.addEventListener("visibilitychange", stamp);
    return () => document.removeEventListener("visibilitychange", stamp);
  }, [view, user, hasUnreadMention, markAllMentionsRead, covered]);

  // A visible Threads pane marks its threads read; `freshThreadIds` keeps rows lit
  // for the visit. Visibility-gated.
  const [freshThreadIds, setFreshThreadIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (view !== "threads") {
      setFreshThreadIds((prev) => (prev.size === 0 ? prev : new Set()));
      return;
    }
    if (!user || !hasNewThreadReplies || covered) return;
    const stamp = () => {
      if (!isReadingNow()) return;
      setFreshThreadIds((prev) => {
        let next: Set<string> | undefined;
        for (const t of threads) {
          if (t.hasNew && !prev.has(t.root.id)) (next ??= new Set(prev)).add(t.root.id);
        }
        return next ?? prev;
      });
      markAllThreadsRead();
    };
    stamp();
    return onReadingResumed(stamp);
  }, [view, user, hasNewThreadReplies, threads, markAllThreadsRead, covered]);

  const displayedThreads = useMemo(
    () =>
      threads.map((t) =>
        !t.hasNew && freshThreadIds.has(t.root.id) ? { ...t, hasNew: true } : t,
      ),
    [threads, freshThreadIds],
  );
  const navChannels = useMemo(
    () => channels.map((c) => ({ name: c.name, go: () => selectChannel(c.idHex) })),
    [channels, selectChannel],
  );
  const channelNav = useChannelNavValue(navChannels);

  // Before the control fold, `channels` holds only the bundle's private channels,
  // so a miss means "not known yet": stay unresolved rather than fall back (and
  // persist or canonicalize the wrong id).
  const channel = useMemo(() => {
    if (channels.length === 0) return undefined;
    if (channelIdHex) {
      const named = channels.find((c) => c.idHex === channelIdHex);
      if (named || !folded) return named;
      return channels[0];
    }
    if (!folded || !autoSelectChannel || channelClosed) return undefined;
    return pickDefaultChannel(
      channels,
      lastChannels[lastChannelKey],
      (c) => c.idHex,
      (c) => c.name,
    );
  }, [channels, channelIdHex, folded, autoSelectChannel, channelClosed, lastChannels, lastChannelKey]);
  // What closing the mobile channel list opens when no channel is selected yet.
  const closeTarget = useMemo(
    () =>
      channel ??
      (folded && !routePane
        ? pickDefaultChannel(channels, lastChannels[lastChannelKey], (c) => c.idHex, (c) => c.name)
        : undefined),
    [channel, folded, routePane, channels, lastChannels, lastChannelKey],
  );

  // Chat scope for in-message app affordances and the app stage (like NIP-29).
  // Per channel, so a kept timeline shown again keeps the scope its rows rendered with.
  const appScope = useKeyedMemo<AppScope | undefined>(
    channel?.idHex ?? null,
    () => (community && channel ? { kind: "concord", community, channel } : undefined),
    [community, channel],
    4,
  );

  // Stable route object per channel, or every message's memo breaks (a kept
  // timeline's rows too, on a revisit).
  const permalinkChannel = channel?.idHex;
  const permalink = useKeyedMemo<ChatRoute | undefined>(
    permalinkChannel ?? null,
    () => (communityId && permalinkChannel ? { kind: "concord", communityId, channelId: permalinkChannel } : undefined),
    [communityId, permalinkChannel],
    4,
  );

  // A Mini App captured this scope at launch; rotations swap keys under the same
  // id, so hand back the live one or it seals under a retired epoch.
  const { refreshScope } = useApps();
  useEffect(() => {
    if (appScope) refreshScope(appScope);
  }, [appScope, refreshScope]);

  // Channel/community mute items each reflect only their own scope (like GroupPage).
  const channelMuteKey = community && channel
    ? concordChannelMuteKey("c2", community.idHex, channel.idHex)
    : undefined;
  const communityMuteKey = community ? `c2:${community.idHex}` : undefined;
  const channelMutedUntil = channelMuteKey ? mutedUntil(channelMuteKey) : undefined;
  const communityMutedUntil = communityMuteKey ? mutedUntil(communityMuteKey) : undefined;

  const cancelLastChannelWrite = useRememberLastChannel(lastChannelKey, channel?.idHex);
  // Desktop only: on mobile the header's Back already reveals the channel list.
  const closeChannel = useCallback(() => {
    if (!communityId || !lastChannelKey) return;
    cancelLastChannelWrite();
    rememberLastChannel(lastChannelKey, "");
    navigateTo(chatRoute({ kind: "concord", communityId }));
  }, [communityId, lastChannelKey, navigateTo, cancelLastChannelWrite]);

  // Canonicalize `/c/<id>` to name the resolved default channel, so the URL and
  // copied links are accurate. `replace` so Back doesn't bounce. Pane routes are
  // left alone.
  useEffect(() => {
    if (!communityId) return;
    if (routePane === "all") rememberAllPane(lastChannelKey, true);
    else if (routeChannelId || routePane) rememberAllPane(lastChannelKey, false);
  }, [communityId, lastChannelKey, routeChannelId, routePane]);
  useEffect(() => {
    if (!communityId || routeChannelId || routePane) return;
    // Left from All messages: a bare `/c/<id>` (the rail) goes back there, not to a channel.
    if (lastViewWasAllPane(lastChannelKey)) {
      navigateTo(chatRoute({ kind: "concord", communityId, pane: "all" }), { replace: true });
      return;
    }
    if (!channel) return;
    navigateTo(chatRoute({ kind: "concord", communityId, channelId: channel.idHex }), {
      replace: true,
    });
  }, [communityId, lastChannelKey, routeChannelId, routePane, channel, navigateTo]);

  const { setTier, setMemberRoles } = useRoles(community);
  const { rekeyChannel, canRekeyChannel } = useChannelRekey(community);
  const { pause: communityPause, setPaused, clearPause } = useCommunityPause(community);
  const pendingJoin = usePendingGuestbookJoin(memberCommunity);
  const ownerHex = folded?.ownerHex ?? community?.owner;
  const messageMentionsEveryone = useCallback(
    (message: ChatMsg) => {
      if (!folded) return false;
      const channelIdHex = message.tags.find(([name, value]) => name === "channel" && value)?.[1];
      return Boolean(
        channelIdHex
        && isEveryoneMention(
          message.content,
          folded.roster,
          folded.ownerHex,
          message.pubkey,
          channelIdHex,
        )
      );
    },
    [folded],
  );
  const iAmOwner = Boolean(user && ownerHex && user.pubkey === ownerHex);
  const roster = folded?.roster;
  const canManageRoles = Boolean(user && folded && isAuthorized(folded.roster, user.pubkey, ownerHex, Permissions.MANAGE_ROLES));
  const canManageMetadata = Boolean(user && folded && isAuthorized(folded.roster, user.pubkey, ownerHex, Permissions.MANAGE_METADATA));
  const canManageChannels = Boolean(user && folded && isAuthorized(folded.roster, user.pubkey, ownerHex, Permissions.MANAGE_CHANNELS));
  // Community pause (CORD-04 §8): everyone drops the chat wire, so the composer is
  // disabled for all; a manager resumes it.
  const communityPaused = Boolean(communityPause);
  const canCreateInvite = Boolean(user && folded && isAuthorized(folded.roster, user.pubkey, ownerHex, Permissions.CREATE_INVITE));
  // Only owner/admins may mint a shareable link; members invite one by one.
  const iAmAdminOrOwner = Boolean(user && (iAmOwner || (roster ? badgeOf(roster, user.pubkey) === "admin" : false)));
  const canKickAny = Boolean(user && folded && isAuthorized(folded.roster, user.pubkey, ownerHex, Permissions.KICK));
  const canBanAny = Boolean(user && folded && isAuthorized(folded.roster, user.pubkey, ownerHex, Permissions.BAN));
  // Reading reports = holding this epoch's Control Plane secret; none on legacy epochs.
  const canReadReports = Boolean(community && reportInboxSecret(community));
  // Channel-targeted authority honors role scope, and on the vsk-13 Roster the Channel's overwrites.
  const canModerateMessages = Boolean(
    user && folded && channel &&
    (folded.rankedRoster
      ? (channelPermissions(folded.roster, ownerHex, user.pubkey, channel.idHex, channel.isPrivate) & Permissions.MANAGE_MESSAGES) !== 0n
      : isAuthorizedIn(folded.roster, user.pubkey, ownerHex, channel.idHex, Permissions.MANAGE_MESSAGES)),
  );
  // Dissolved, `excluded` (rotated out) and `stranded` communities stay readable
  // but write-dead; folded into `canWrite` to freeze every write path. Dissolved
  // offers a local "Remove": the owner can't edit members' self-encrypted lists.
  const { data: dissolved } = useDissolved(community);
  // A running Timeout stops composition, edits and reactions (CORD-04 §8).
  const { timeouts: guestbookTimeouts, coalesced: guestbookMembers } = useGuestbook(community);
  const timedOut = Boolean(user && timeoutRunning(guestbookTimeouts.get(user.pubkey), clockNowMs()));
  const canWrite = Boolean(user && channel && !dissolved && !excluded && !stranded && !timedOut);
  // A restricted Channel takes posts from its writers alone (CORD-03 §1); reactions still go.
  const canPost = useCanPost(community, channel?.idHex);
  const canComment = useCanComment(community, channel?.idHex);
  const writerKey = useUndecryptedWriterKey(community, channel?.idHex);
  const retryWriterKey = writerKey.retry;
  const retryWriterKeyClick = useStableCallback(() => {
    void retryWriterKey().then((took) => {
      if (!took) {
        toast({
          title: t({ id: "concordPage.composer.keyUndecryptedFailed", defaultMessage: "Your signer still didn't decrypt your key" }),
          variant: "destructive",
        });
      }
    });
  });
  const sendDenied = Boolean(user && channel && !sendsIn(folded, channel.idHex, user.pubkey));
  const reachesReaders = useCanReact(community, channel?.idHex);
  const canReact = Boolean(user && channel && reactsIn(folded, channel.idHex, user.pubkey) && reachesReaders);
  const restrictedChannel = Boolean(folded && channel && !everyoneSends(folded.roster, channel.idHex));

  const moderationAccess: ModerationAccess = useMemo(
    () => moderationAccessFor({ canManageRoles, canKickAny, canBanAny, canCreateInvite, canReadReports, dissolved: Boolean(dissolved) }),
    [canManageRoles, canKickAny, canBanAny, canCreateInvite, canReadReports, dissolved],
  );
  // The list of sections is a phone page; on desktop the sidebar lists them, so open the first.
  useEffect(() => {
    if (view !== "manage" || !autoSelectChannel || !communityId) return;
    navigateTo(chatRoute({ kind: "concord", communityId, pane: firstModerationPane(moderationAccess) ?? "settings" }), { replace: true });
  }, [view, autoSelectChannel, communityId, moderationAccess, navigateTo]);

  const { transport: baseTransport, span: timelineSpan, reactionsFor, allMessages, calendar, timerEntries, bannedEntries, openedById, trustedAuthors, posts, changePost } = useTransport(
    community,
    channel,
    canWrite,
    canModerateMessages,
    channelIdHex,
    route,
    canReact,
  );

  // Purge expired disappearing messages (CORD-08 §3); hygiene, reads filter anyway.
  const sweepIdHex = community?.idHex;
  useEffect(() => (sweepIdHex ? scheduleExpiredSweep(sweepIdHex) : undefined), [sweepIdHex]);

  // Pins (CORD-04 §7) need the ORIGINAL seal, from the opened-rumor cache.
  const pins = usePins(community, channel, openedById);
  // Via a ref so this per-row toggle keeps a stable identity.
  const pinDeps = useRef({ pins, openedById });
  pinDeps.current = { pins, openedById };
  const togglePin = useCallback(
    (event: ChatMsg) => {
      const { pins, openedById } = pinDeps.current;
      const run = async () => {
        try {
          if (pins.isPinned(event.id)) {
            await pins.unpin({ rumorId: event.id });
            return;
          }
          const opened = openedById.get(event.id);
          if (!opened) throw new Error(
              t({ id: "concordPage.pin.notLoaded", defaultMessage: "That message isn't loaded anymore. Scroll to it and try again." }),
            );
          await pins.pin({ opened });
          toast({ title: t({ id: "concordPage.pin.pinned", defaultMessage: "Pinned" }) });
        } catch (e) {
          toast({ title: t({ id: "concordPage.pin.updateFailed", defaultMessage: "Couldn't update pins" }), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
        }
      };
      void run();
    },
    [],
  );
  // Git activity is its own domain; this only merges display order with chat.
  const gitAttachments = useMemo(
    () => channelGitRepositoryAttachments(folded?.channels.get(channel?.idHex ?? "")?.metadata ?? { name: channel?.name ?? "", private: Boolean(channel?.isPrivate) }),
    [folded, channel?.idHex, channel?.name, channel?.isPrivate],
  );
  const gitActivity = useChannelGitActivity(channel?.idHex, gitAttachments);
  // Only moderators are told a banned member's posts were here; for everyone else they're simply gone.
  const showBannedHidden = canBanAny || canModerateMessages;
  const joinsChannel = useMemo(() => announcementChannel(folded), [folded]);
  const announcesJoins = config.showMemberJoins && Boolean(channel && channel.idHex === joinsChannel);
  const viewerJoinedMs = useCommunityEntry(community?.idHex)?.added_at;
  const joinEntries = useMemo(
    () => (announcesJoins && folded ? joinAnnouncements(guestbookMembers, folded, viewerJoinedMs) : NO_JOIN_ENTRIES),
    [announcesJoins, guestbookMembers, folded, viewerJoinedMs],
  );
  const mixedEntries = useMemo(() => {
    const messages = baseTransport.messages;
    // Joins older than the loaded history wait for it, or every past join would pile up above it.
    const oldestLoaded = baseTransport.hasMore && messages.length > 0 ? messages[0].created_at : -Infinity;
    const joins = oldestLoaded === -Infinity ? joinEntries : joinEntries.filter((e) => e.createdAt >= oldestLoaded);
    const extra: ChannelTimelineEntry[] = [...timerEntries, ...(showBannedHidden ? bannedEntries : []), ...joins];
    const merged = groupMemberJoins(mergeChannelTimeline(messages, gitActivity.activities, extra));
    const to = timelineSpan?.to;
    if (!timelineSpan || to === undefined) return merged;
    // A detached run shows only its own span; activity either side sits past a gap.
    const { from } = timelineSpan;
    return merged.filter((entry) => entry.type === "chat" || (entry.createdAt >= from && entry.createdAt <= to));
  }, [baseTransport.messages, baseTransport.hasMore, timelineSpan, gitActivity.activities, timerEntries, bannedEntries, showBannedHidden, joinEntries]);
  // Memoized: rebuilding it allocates the full timeline.
  const dividerEntries = useMemo(
    () =>
      // A placeholder for hidden posts is nothing new to read.
      mixedEntries.flatMap((entry) => entry.type === "banned-hidden" || entry.type === "member-joined" || entry.type === "membership" ? [] : [{
        id: entry.id,
        createdAt: entry.createdAt,
        author: entry.type === "chat" ? entry.message.pubkey : entry.type === "dm-timer" ? entry.author : entry.type === "git-ticket-opened" ? entry.activity.ticket.author : entry.type === "git-comment" ? entry.activity.comment.author : entry.type === "git-ci-run" ? entry.activity.run.author : entry.activity.status.author,
      }]),
    [mixedEntries],
  );
  const newDividerId = useNewMessagesDivider(channel?.idHex ?? "", dividerEntries, user?.pubkey, baseTransport.hasMore);
  const openProjectItem = useCallback((item: ProjectWorkItem) => {
    const ticket = projects.ticketsById.get(item.id);
    if (!ticket) return;
    closeThreadRef.current();
    setOpenTicket(ticket);
    void projects.refreshTicket(ticket);
  }, [projects]);
  // Stable identity (depends on `refreshTicket`, not the rebuilt result object).
  const refreshChannelTicket = gitActivity.refreshTicket;
  const openChannelTicket = useCallback((ticket: GitTicket) => {
    closeThreadRef.current();
    setOpenTicket(ticket);
    void refreshChannelTicket(ticket);
  }, [refreshChannelTicket]);
  // Merge channel activity with the Projects history so a ticket reads complete.
  const panelActivities = useMemo(
    () => projects.activities.length === 0
      ? gitActivity.activities
      : sortAndDedupeGitTimelineActivities([...gitActivity.activities, ...projects.activities]),
    [gitActivity.activities, projects.activities],
  );
  const gitActions = useGitWorkItemActions();
  // No first-tag fallback: `a` tag order is author-controlled, so guessing could
  // grant a fork owner status controls. Controls appear once projects data lands.
  const ticketRepository = useCallback((ticket: GitTicket): GitWorkItemRepository | undefined => {
    const held = new Set(projects.repos.map((repo) => repo.coord));
    const address = matchGitTicketRepository(ticket, held);
    if (!address) return undefined;
    const repo = projects.repos.find((candidate) => candidate.coord === address.coordinate);
    return { address, maintainers: repo?.contributors ?? [] };
  }, [projects.repos]);
  const canSetTicketStatus = useMemo(() => {
    if (!user?.pubkey || !openTicket) return false;
    const repository = ticketRepository(openTicket);
    if (!repository) return false;
    return trustedGitStatusAuthors(
      openTicket,
      { owner: repository.address.owner, maintainers: [...repository.maintainers] },
    ).has(user.pubkey);
  }, [user?.pubkey, openTicket, ticketRepository]);
  const ticketActions = useMemo(() => ({
    viewerPubkey: user?.pubkey,
    onComment: user
      ? async (ticket: GitTicket, content: string, tags?: readonly string[][]) => {
          await gitActions.commentOnTicket(ticket, content, projects.relaysForCoordinates(ticket.repositoryAddresses.map((address) => address.coordinate)), tags);
        }
      : undefined,
    onEditComment: user
      ? async (ticket: GitTicket, comment: GitComment, content: string) => {
          await gitActions.editTicketComment(ticket, comment, content, projects.relaysForCoordinates(ticket.repositoryAddresses.map((address) => address.coordinate)));
        }
      : undefined,
    onDeleteComment: user
      ? async (ticket: GitTicket, comment: GitComment) => {
          await gitActions.deleteTicketComment(ticket, comment, projects.relaysForCoordinates(ticket.repositoryAddresses.map((address) => address.coordinate)));
        }
      : undefined,
    onSetStatus: async (ticket: GitTicket, statusKind: GitStatusKind) => {
      const repository = ticketRepository(ticket);
      if (!repository) return;
      await gitActions.setTicketStatus(ticket, repository, statusKind, projects.relaysForCoordinates([repository.address.coordinate]));
    },
    canSetStatus: canSetTicketStatus,
  }), [user, gitActions, projects, ticketRepository, canSetTicketStatus]);
  const handleCreateIssue = useCallback(async (repoCoord: string, subject: string, body: string, media?: readonly string[][], labels?: readonly string[]) => {
    const address = parseGitRepositoryAddress(repoCoord);
    if (!address) throw new Error(t({ id: "concordPage.unknownRepository", defaultMessage: "Unknown repository." }));
    const repo = projects.repos.find((candidate) => candidate.coord === repoCoord);
    await gitActions.openIssue({ address, maintainers: repo?.contributors ?? [] }, subject, body, projects.relaysForCoordinates([repoCoord]), media, labels);
  }, [gitActions, projects]);
  const { mutateAsync: send } = useSendMessage(community, channel);

  // Mark the open channel read while on screen (and on refocus), also advancing
  // mentions/threads stamps for what it shows. The stamp is the MAX of the newest
  // rendered row and the badge's `latest`: the render fold drops rows the badge
  // counts (mod deletes, banned, expired), and markRead is monotonic, so the
  // rendered row alone could leave the channel unread forever.
  const channelIdForRead = channel?.idHex;
  const readerPubkey = user?.pubkey;
  // Read in stamp() rather than as a dep, so read-state changes don't re-register the listener.
  const unreadByChannelRef = useRef(unreadByChannel);
  unreadByChannelRef.current = unreadByChannel;
  useEffect(() => {
    if (!readerPubkey || !channelIdForRead || covered) return;
    // Newest rendered row; may be 0 (badge `latest` still clears it; markChannelRead ignores <= 0).
    const latest = mixedEntries[mixedEntries.length - 1]?.createdAt ?? 0;

    // Newest visible mention of the user and newest reply per participated thread.
    let newestMention = 0;
    const followedRoots = new Set(threads.map((t) => t.root.id));
    const replyStamps = new Map<string, number>();
    for (const m of allMessages) {
      if (
        m.pubkey !== readerPubkey &&
        m.created_at > newestMention &&
        m.tags.some(([n, v]) => n === "p" && v === readerPubkey)
      ) {
        newestMention = m.created_at;
      }
      const root = replyTargetOf(m);
      if (root && followedRoots.has(root) && m.created_at > (replyStamps.get(root) ?? 0)) {
        replyStamps.set(root, m.created_at);
      }
    }

    const stamp = () => {
      if (!isReadingNow()) return;
      const badgeLatest = unreadByChannelRef.current[channelIdForRead]?.latest ?? 0;
      markChannelRead(channelIdForRead, Math.max(latest, badgeLatest));
      if (newestMention > 0) markMentionsRead(newestMention);
      for (const [root, ts] of replyStamps) markThreadRead(root, ts);
    };
    stamp();
    return onReadingResumed(stamp);
  }, [readerPubkey, channelIdForRead, mixedEntries, allMessages, threads, markChannelRead, markMentionsRead, markThreadRead, covered]);

  const { leave, isLeaving, dissolve, createChannel, duplicateChannel, mintAccessRole, setChannelCategory, arrangeChannels, nameCategory } =
    useCommunityManagement(community);
  const retireLinks = useRetireCommunityLinks(community);
  /** Dissolve toast Retry: runs the retirement's own `retry` with what missed. */
  const showRetirementMiss = (outcome: RetirementOutcome) => {
    const retry = outcome.retry;
    if (!retry) return;
    toast(dissolveMissToast(outcome, () => {
      void retry().then(
        (next) => (next.retry ? showRetirementMiss(next) : toast({ title: t({ id: "concordPage.dissolve.linksTakenDown", defaultMessage: "Invite links and listings taken down" }) })),
        () => showRetirementMiss(outcome),
      );
    }));
  };

  /** File one channel from the sidebar context menu (same edition as settings). */
  const fileChannel = useCallback(
    async (channelIdHex: string, category: string | undefined) => {
      try {
        await setChannelCategory({ channelIdHex, category });
      } catch (e) {
        toast({
          title: t({ id: "concordPage.channel.moveFailed", defaultMessage: "Couldn't move the channel" }),
          description: e instanceof Error ? e.message : undefined,
          variant: "destructive",
        });
      }
    },
    [setChannelCategory],
  );

  /** The column the drag pans by hand on touch (rows are `touch-action: none`). */
  const channelScrollRef = useRef<HTMLElement | null>(null);

  /** Measure drop points at pickup: each row's top and bottom edge; nearest-y wins. */
  const measureDropSlots = useCallback((): ChannelDropSlot[] => {
    const root = channelScrollRef.current;
    if (!root) return [];
    const out: ChannelDropSlot[] = [];
    let rows = 0;
    for (const el of root.querySelectorAll<HTMLElement>("[data-ch-slot]")) {
      const index = Number(el.dataset.chIndex);
      if (!Number.isInteger(index)) continue;
      const category = el.dataset.chCategory || undefined;
      const rect = el.getBoundingClientRect();
      // An empty Category is one slot, at its place in the list.
      if (el.dataset.chEmpty !== undefined) {
        out.push({ index, category, y: rect.top + rect.height / 2 });
        continue;
      }
      rows++;
      out.push({ index, category, y: rect.top });
      out.push({ index: index + 1, category, y: rect.bottom });
    }
    // Present only mid-drag (hence re-measured after the chrome mounts); index = row count.
    const zone = root.querySelector<HTMLElement>("[data-ch-newzone]");
    if (zone) {
      const rect = zone.getBoundingClientRect();
      out.push({
        index: rows,
        category: undefined,
        y: rect.top + rect.height / 2,
        newCategory: true,
      });
    }
    return out;
  }, []);

  const commitDrop = useCallback(
    (sourceIdHex: string, drop: ChannelDrop) => {
      const source = renderedChannels.find((c) => c.idHex === sourceIdHex);
      if (!source) return;
      // A new category needs a name: the drop opens the naming prompt.
      if (drop.newCategory) {
        setCategoryPrompt({ channels: [source], initial: "" });
        return;
      }
      const before = arrangedBefore(renderedChannels, Boolean(rankedNames));
      const plan = planChannelDrop(before, sourceIdHex, drop.index, drop.category);
      const changes = dropChanges(before, plan, sourceIdHex, Boolean(rankedNames));
      if (changes.length === 0) return;
      // Show the whole planned arrangement (what the sidebar will read once landed).
      setPendingArrangement(pendingFromPlan(plan));
      void arrangeChannels(changes).catch((e: unknown) => {
        // Nothing published: restore the sidebar.
        setPendingArrangement(null);
        toast({
          title: t({ id: "concordPage.channel.rearrangeFailed", defaultMessage: "Couldn't rearrange the channels" }),
          description: e instanceof Error ? e.message : undefined,
          variant: "destructive",
        });
      });
    },
    [renderedChannels, arrangeChannels, rankedNames],
  );

  const channelDrag = useChannelDrag({
    enabled: canManageChannels,
    columnRef: channelScrollRef,
    measure: measureDropSlots,
    onDrop: commitDrop,
  });

  /** What the floating ghost carries. */
  const draggedChannel = channelDrag.sourceIdHex
    ? (renderedChannels.find((c) => c.idHex === channelDrag.sourceIdHex) ?? null)
    : null;

  /**
   * Re-file every channel in a category (rename / ungroup). Sequential so a
   * rate-limited relay doesn't drop some; each is its own entity, so partial
   * failure is safe. Renaming onto an existing name merges.
   */
  const refileCategory = useCallback(
    async (members: readonly Channel[], category: string | undefined) => {
      let moved = 0;
      try {
        for (const member of members) {
          await setChannelCategory({ channelIdHex: member.idHex, category });
          moved += 1;
        }
      } catch (e) {
        toast({
          title:
            moved > 0
              ? t(
                  { id: "concordPage.category.partialMove", defaultMessage: "Only moved {moved} of {total} channels" },
                  { moved, total: members.length },
                )
              : t({ id: "concordPage.category.moveFailed", defaultMessage: "Couldn't move the channels" }),
          description: e instanceof Error ? e.message : undefined,
          variant: "destructive",
        });
      }
    },
    [setChannelCategory],
  );
  const handleCreateRepositoryChannel = useCallback(async (name: string, repository: WizardRepository) => {
    const { channelIdHex: created } = await createChannel({
      name,
      repository: { address: repository.coordinate, relayHints: repository.relayHints },
    });
    selectChannel(created);
  }, [createChannel, selectChannel]);
  const connectedCoordinates = useMemo(
    () => new Set([...gitAttachmentsByChannel.values()].flatMap((list) => list.filter((a) => a.detachedAt === undefined).map((a) => a.address.coordinate))),
    [gitAttachmentsByChannel],
  );
  const { coalesced, nicknames, pictures, refound } = useGuestbook(community);

  // Voice (CORD-07): broker from config; channel rows subscribe to presence themselves.
  const { joinConcordCall, activeCall } = useCall();
  // Community brokers (CORD-02 §6) from the fold already held.
  const avBrokers = useMemo(() => communityAvBrokers(folded?.metadata), [folded?.metadata]);
  const voiceRelays = useMemo(() => communityVoiceRelays(folded?.metadata), [folded?.metadata]);
  const { data: activeBroker } = useVoiceBroker(channel, avBrokers);
  const inThisVoice = Boolean(
    activeCall?.concord && channel && activeCall.concord.channel.idHex === channel.idHex,
  );

  const { guard: guardVoiceSwitch, dialog: voiceSwitchDialog } = useVoiceSwitchGuard();
  const connectVoice = useCallback(
    async (community: Community, ch: Channel, broker: string | null) => {
      if (await joinPeerToPeer(voiceRelays)) {
        // This device chose to call over iroh: no LiveKit server is asked (CORD-07 §8).
        joinConcordCall({ community, channel: ch, broker: null, peerToPeer: true });
        return;
      }
      let resolved = broker;
      if (!resolved) {
        // Broker may be loading or a cached `null`; re-run the rendezvous live.
        const roomHex = ch.voice.room.pk;
        resolved = roomHex ? await resolveVoiceBroker(roomHex, avBrokers) : null;
      }
      if (!resolved && (await peerToPeerAvailable(voiceRelays))) {
        // No LiveKit server to be on: the call goes ahead peer to peer (CORD-07 §8).
        joinConcordCall({ community, channel: ch, broker: null });
        return;
      }
      if (!resolved) {
        toast({
          title: t({ id: "concordPage.voice.unavailable", defaultMessage: "Voice unavailable" }),
          description: avBrokers.length > 0
            ? t({
                id: "concordPage.voice.communityServersDown",
                defaultMessage:
                  "None of this community's voice servers answered. Your own server isn't used here, because a community that sets voice servers uses only those.",
              })
            : t({
                id: "concordPage.voice.noServer",
                defaultMessage:
                  "No reachable voice server. Add one to this community under Settings → Network, or set your own under Settings → Voice.",
              }),
          variant: "destructive",
        });
        return;
      }
      // Members on another broker are reported by the room (it knows the real origin).
      joinConcordCall({ community, channel: ch, broker: resolved });
    },
    [joinConcordCall, avBrokers, voiceRelays],
  );
  const handleJoinVoice = useCallback(
    (ch: Channel, broker: string | null) => {
      if (!community || !user) return;
      if (activeCall?.concord?.channel.idHex === ch.idHex) return; // already there
      if (!mayConnect(folded, ch.idHex, ch.isPrivate, user.pubkey)) {
        toast({ title: t({ id: "concordPage.voice.cantConnect", defaultMessage: "You can't connect to this channel" }), variant: "destructive" });
        return;
      }
      // In another call: ask first, unless turned off in Settings › Voice.
      guardVoiceSwitch(ch.name, () => void connectVoice(community, ch, broker));
    },
    [community, user, activeCall, folded, guardVoiceSwitch, connectVoice],
  );
  // What every sidebar row gets: stable, reading the latest through a ref.
  const joinVoiceRef = useRef(handleJoinVoice);
  joinVoiceRef.current = handleJoinVoice;
  const onRowJoinVoice = useCallback((ch: Channel, broker: string | null) => joinVoiceRef.current(ch, broker), []);

  const onSelfRemoved = useCallback(() => navigateTo("/"), [navigateTo]);
  const [creatingChannel, setCreatingChannel] = useState(false);

  // Close the create-channel wizard on community switch (permissions differ).
  useEffect(() => {
    setCreatingChannel(false);
    setCommunityMenuOpen(false);
  }, [communityId]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [addMembersOpen, setAddMembersOpen] = useState(false);
  const [shareDiscoverOpen, setShareDiscoverOpen] = useState(false);
  const [communityDiscoverOpen, setCommunityDiscoverOpen] = useState(false);
  const [banTarget, setBanTarget] = useState<string | null>(null);
  const [kickTarget, setKickTarget] = useState<string | null>(null);
  const [nicknameTarget, setNicknameTarget] = useState<string | null>(null);
  const [timeoutTarget, setTimeoutTarget] = useState<string | null>(null);
  const standing = useMemberStanding(community);
  // Stable single-element arrays: a fresh `[target]` retriggers the dialog's
  // reset effect mid-mutation.
  const kickTargets = useMemo(() => (kickTarget ? [kickTarget] : null), [kickTarget]);
  const banTargets = useMemo(() => (banTarget ? [banTarget] : null), [banTarget]);
  const [rotateKeysOpen, setRotateKeysOpen] = useState(false);
  const openRotateKeys = useCallback(() => setRotateKeysOpen(true), []);
  /** Pending "name a category" prompt: create (file one channel) or rename (re-file all). */
  const [categoryPrompt, setCategoryPrompt] = useState<
    { channels: Channel[]; initial: string; categoryId?: string } | null
  >(null);
  // Community-name header menu, expanding inline below the header.
  const [communityMenuOpen, setCommunityMenuOpen] = useState(false);
  // Asked in the app: a host that suppresses window.confirm answers "no" unasked.
  const [confirmingDissolve, setConfirmingDissolve] = useState(false);
  const [membersPreferred, toggleMembersVisible] = useMemberListVisible();
  // Management pages are forms, not a conversation: the docked member list stays closed there.
  const membersPaged = Boolean(managedPane) || view === "manage";
  const membersVisible = membersPreferred && !membersPaged;
  // The roster slides only on a toggle: a page switch snaps it, or the new page reflows
  // through the width animation.
  const [membersMotion, setMembersMotion] = useState({ paged: membersPaged, preferred: membersPreferred, animate: true });
  if (membersMotion.paged !== membersPaged || membersMotion.preferred !== membersPreferred) {
    setMembersMotion({ paged: membersPaged, preferred: membersPreferred, animate: membersMotion.paged === membersPaged });
  }
  // Header search: community-wide results replace the timeline while active.
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFilters, setSearchFilters] = useState<SearchFilters>(EMPTY_SEARCH_FILTERS);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [createEventOpen, setCreateEventOpen] = useState(false);
  // Mobile: the community root shows the channel list; a deep link (a channel, or a pane
  // like Manage community or Mentions) opens that page.
  const [channelsOpen, setChannelsOpen] = useState(!routeChannelId && !routePane);
  // The page is reused across communities, so reset the reveal during render (an
  // effect would flash the previous chat). Keyed on the COMMUNITY only: the root
  // redirect to a channel would otherwise re-close the list.
  const [navKey, setNavKey] = useState(communityId);
  if (navKey !== communityId) {
    setNavKey(communityId);
    setChannelsOpen(!routeChannelId && !routePane);
  }
  // A permalink must show the chat pane, even within the already-open community.
  // Keyed per NAVIGATION (like `useMessagePermalink`), so tapping one notification
  // twice lands twice; the mount seeds rather than fires. Back/forward onto a
  // channel shows its chat too, or walking history from the list moves nothing on screen;
  // back onto the community root shows its list, as the chat there has no channel.
  const [focusNavKey, setFocusNavKey] = useState(location.key);
  if (focusNavKey !== location.key) {
    setFocusNavKey(location.key);
    if (route?.messageId || (navigationType === "POP" && (routeChannelId || routePane))) setChannelsOpen(false);
    else if (navigationType === "POP") setChannelsOpen(true);
  }
  // The open channel's route (thread panel, message links, legacy query redirects).
  const channelRoute = useMemo(
    () =>
      communityId && channel
        ? ({ kind: "concord", communityId, channelId: channel.idHex } as const)
        : undefined,
    [communityId, channel],
  );
  const {
    threadRoot,
    lastThreadRoot,
    expanded: threadExpanded,
    setExpanded: setThreadExpanded,
    autoFocus: threadAutoFocus,
    chatColumnClass,
    openThread,
    onOpenThread: onOpenThreadCb,
    closeThread,
  } = useThreadPanel({ room: channelRoute, messages: allMessages, canWrite: canWrite && canPost });
  closeThreadRef.current = closeThread;
  const [ticketThreadKey, setTicketThreadKey] = useState(threadRoot?.id);
  if (ticketThreadKey !== threadRoot?.id) {
    setTicketThreadKey(threadRoot?.id);
    if (threadRoot) setOpenTicket(undefined);
  }

  // Search resets on any channel or community switch.
  const searchNavKey = `${communityId ?? ""}|${routeChannelId ?? ""}`;
  const [searchKey, setSearchKey] = useState(searchNavKey);
  if (searchKey !== searchNavKey) {
    setSearchKey(searchNavKey);
    setSearchOpen(false);
    setSearchFilters(EMPTY_SEARCH_FILTERS);
  }
  const [replyTo, setReplyTo] = useState<ChatMsg | undefined>(undefined);

  // Tell the native notification service what's on screen. roomKey shapes must
  // match the service: `c2:<channelIdHex>` and `c2:<channelIdHex>:t:<rootId>`.
  useActiveRoom(
    channel?.idHex ? `c2:${channel.idHex}` : undefined,
    channel?.idHex && threadRoot ? `c2:${channel.idHex}:t:${threadRoot.id}` : undefined,
  );

  // Member list: Guestbook ∪ observed authors ∪ roster, minus banned (CORD-02 §5).
  // Admin/Mod badges follow only the STOCK roles, never permission-bit inference.
  const memberAdmins = useMemo(() => {
    const out: Array<{ pubkey: string; roles: string[] }> = [];
    if (ownerHex) out.push({ pubkey: ownerHex, roles: ["owner"] });
    if (roster) {
      const stockAdmin = roster.roles.find((r) => r.name === "Admin" && r.scope.kind === "server")?.roleId;
      const stockModerator = roster.roles.find((r) => r.name === "Moderator" && r.scope.kind === "server")?.roleId;
      for (const g of roster.grants) {
        if (g.member === ownerHex) continue;
        const badge = stockAdmin && g.roleIds.includes(stockAdmin)
          ? "admin"
          : stockModerator && g.roleIds.includes(stockModerator)
            ? "moderator"
            : undefined;
        if (badge) out.push({ pubkey: g.member, roles: [badge] });
      }
    }
    return out;
  }, [roster, ownerHex]);

  // Per-member Roles picker in CORD-04 §3 order, each flagged by whether the viewer
  // outranks it (so un-assignable roles render disabled).
  const roleCatalog = useMemo(() => {
    if (!roster || !user) return undefined;
    return [...roster.roles]
      .sort(byDisplayOrder)
      .map((r): RolePickerOption => {
        const scoped = r.scope.kind === "channel" ? folded?.channels.get(r.scope.channelId) : undefined;
        return {
          id: r.roleId,
          name: r.name,
          color: r.color,
          // A deleted/unknown channel: keep the role listed, without a hint.
          channelName: r.scope.kind === "channel" ? (scoped && !scoped.deleted ? scoped.name : null) : undefined,
          assignable: canActOnPosition(roster, user.pubkey, ownerHex, r.position, Permissions.MANAGE_ROLES),
        };
      });
  }, [roster, user, ownerHex, folded]);

  // Per channel, its scoped Roles — the access list (CORD-04 §2).
  const channelRoleCatalog = useMemo(() => {
    const out = new Map<string, Array<{ id: string; name: string }>>();
    for (const r of roster?.roles ?? []) {
      if (r.scope.kind !== "channel") continue;
      const at = out.get(r.scope.channelId) ?? [];
      at.push({ id: r.roleId, name: r.name });
      out.set(r.scope.channelId, at);
    }
    return out;
  }, [roster]);

  const memberRoleIds = useMemo(
    () => Object.fromEntries((roster?.grants ?? []).map((g) => [g.member, g.roleIds])),
    [roster],
  );
  const roleIntent = useRoleIntent(memberRoleIds, setMemberRoles);
  const { rolesFor: intendedRolesFor, isPending: isRoleTogglePending } = roleIntent;

  const memberRolesValue = useMemo<MemberRolesValue>(() => {
    const byId = new Map((roster?.roles ?? []).map((r) => [r.roleId, r]));
    const cache = new Map<string, Array<{ id: string; name: string; color: number }>>();
    const tiers = new Map<string, StaffTier | undefined>();
    const staffRoles = new Map<string, MemberRole | undefined>();
    return {
      rolesOf: (pubkey: string) => {
        const cached = cache.get(pubkey);
        if (cached) return cached;
        const held = (roster?.grants ?? []).find((g) => g.member === pubkey)?.roleIds ?? [];
        const out = held
          .map((id) => byId.get(id))
          .filter((r): r is NonNullable<typeof r> => Boolean(r))
          .sort(byDisplayOrder)
          .map((r) => ({ id: r.roleId, name: r.name, color: r.color }));
        cache.set(pubkey, out);
        return out;
      },
      staffTierOf: (pubkey: string) => {
        if (pubkey === ownerHex) return "owner";
        if (!roster) return undefined;
        if (!tiers.has(pubkey)) tiers.set(pubkey, badgeOf(roster, pubkey));
        return tiers.get(pubkey);
      },
      staffRoleOf: (pubkey: string) => {
        if (pubkey === ownerHex || !roster) return undefined;
        if (!staffRoles.has(pubkey)) {
          const r = staffRoleOf(roster, pubkey);
          staffRoles.set(pubkey, r && { id: r.roleId, name: r.name, color: r.color });
        }
        return staffRoles.get(pubkey);
      },
    };
  }, [roster, ownerHex]);

  const canEditMemberRoles = useCallback(
    (pubkey: string) => {
      if (!roster || !user) return false;
      // The owner may self-grant roles cosmetically; nobody else may target the owner.
      if (user.pubkey === ownerHex && pubkey === ownerHex) return true;
      return canActOnMember(roster, user.pubkey, ownerHex, pubkey, Permissions.MANAGE_ROLES);
    },
    [roster, user, ownerHex],
  );

  // EVERY live Private Channel, flagged by whether I hold its key.
  const privateChannelsHere = useMemo(() => {
    if (!community || !folded) return [] as Array<{ idHex: string; heldByMe: boolean }>;
    const heldIds = new Set(community.privateChannels.map((ch) => bytesToHex(ch.id)));
    const out: Array<{ idHex: string; heldByMe: boolean }> = [];
    for (const [idHex, def] of folded.channels) {
      if (def.deleted || !def.isPrivate) continue;
      out.push({ idHex, heldByMe: heldIds.has(idHex) });
    }
    return out;
  }, [community, folded]);

  // Observed authors across every held channel (the shared read the unread badges
  // already hold), not only the open one's.
  const channelIdsHere = useMemo(() => channels.map((c) => c.idHex), [channels]);
  const { byChannel: communityRumors } = useCommunityRumors(community?.idHex, channelIdsHere);
  const observed = useMemo(() => observedAuthors(communityRumors, allMessages), [communityRumors, allMessages]);
  // The owner writes the departures of Bans lifted before un-bans wrote their own (Vector).
  useHealBanDepartures(community, observed);
  // `observed` changes with every message in any channel while the set almost never
  // does: the previous array is kept while its members are the same, so the member
  // panel, composers and everything else handed it don't re-render per message.
  const memberPubkeysRef = useRef<string[]>([]);
  const memberPubkeys = useMemo(() => {
    const banned = folded?.banned ?? new Set<string>();
    const set = completeMemberlist(coalesced, observed, banned, folded?.bannedAt, refound);
    for (const g of roster?.grants ?? []) if (g.roleIds.length > 0 && !banned.has(g.member)) set.add(g.member);
    if (ownerHex) set.add(ownerHex);
    if (user && !banned.has(user.pubkey)) set.add(user.pubkey);
    const next = [...set];
    const prev = memberPubkeysRef.current;
    if (prev.length === next.length && next.every((pk, i) => prev[i] === pk)) return prev;
    memberPubkeysRef.current = next;
    return next;
  }, [coalesced, observed, roster, ownerHex, user, folded, refound]);

  // The roster arrives in stages until the guestbook has been walked; the member panel
  // holds its counts till then. A walk that never completes (relays down) gives up at 10s.
  const rosterWalked = useGuestbookWalked(community);
  // Keyed by community, so a switch needs no reset render; no timer once walked.
  const [rosterWaitOverFor, setRosterWaitOverFor] = useState<string>();
  const rosterIdHex = community?.idHex;
  useEffect(() => {
    if (!rosterIdHex || rosterWalked) return;
    const timer = setTimeout(() => setRosterWaitOverFor(rosterIdHex), 10_000);
    return () => clearTimeout(timer);
  }, [rosterIdHex, rosterWalked]);
  const rosterLoading = !!community && !rosterWalked && rosterWaitOverFor !== rosterIdHex;

  // One Set identity per member-list change, shared by memoized git rows and the ticket panel.
  const memberSet = useMemo(() => new Set(memberPubkeys), [memberPubkeys]);

  // While approval to post is on, who can read but not yet post: the member panel files them apart.
  const awaitingApprovalRef = useRef<string[]>([]);
  const awaitingApprovalList = useMemo(() => {
    const next = folded && gateState(folded).on ? [...awaitingApproval(folded, coalesced)].sort() : [];
    const prev = awaitingApprovalRef.current;
    if (prev.length === next.length && next.every((pk, i) => prev[i] === pk)) return prev;
    awaitingApprovalRef.current = next;
    return next;
  }, [folded, coalesced]);

  // Hoisted role sections (Role.display): position order, filed under the highest
  // hoisted role only (owner included).
  const roleSections = useMemo(() => {
    if (!roster) return undefined;
    const memberSet = new Set(memberPubkeys);
    const hoisted = roster.roles
      .filter((r) => r.display)
      .sort(byDisplayOrder);
    if (hoisted.length === 0) return undefined;
    const placed = new Set<string>();
    const sections = hoisted.map((role) => {
      const holders = roster.grants
        .filter((g) => g.roleIds.includes(role.roleId) && memberSet.has(g.member) && !placed.has(g.member))
        .map((g) => g.member)
        .sort();
      for (const m of holders) placed.add(m);
      return { id: role.roleId, name: role.name, color: role.color, members: holders };
    });
    return sections.filter((s) => s.members.length > 0);
  }, [roster, memberPubkeys]);

  // A private channel's member panel lists only those entitled to its key (CORD-03).
  const { panelChannel, entitledHere, addableChannelRoles, addMemberCandidates } = useMemberPanelScope({
    view,
    channel,
    roster,
    ownerHex,
    memberPubkeys,
    channelRoleCatalog,
    roleCatalog,
  });
  const panelMembers = useMemo(() => memberPubkeys.filter(entitledHere), [memberPubkeys, entitledHere]);
  const panelAdmins = useMemo(() => memberAdmins.filter((a) => entitledHere(a.pubkey)), [memberAdmins, entitledHere]);
  const panelSections = useMemo(
    () => roleSections?.map((s) => ({ ...s, members: s.members.filter(entitledHere) })).filter((s) => s.members.length > 0),
    [roleSections, entitledHere],
  );

  useEffect(() => setAddMembersOpen(false), [panelChannel?.idHex]);
  // The mobile member overlay closes on room/community switch, list reveal, or back.
  const [membersOpen, setMembersOpen] = useMobileMembersOverlay(
    `${communityId ?? ""}|${channel?.idHex ?? ""}`,
    channelsOpen,
  );
  // Read only while something shows it: the menu (Boost appears only for a listed
  // community), the member list's booster badges, or the boost dialog.
  const discoverListingsWanted = !!user && !dissolved
    && (communityMenuOpen || communityDiscoverOpen || membersVisible || membersOpen);
  const { listings: discoverListings } = useCommunityDiscoverListings(community, NO_SIGNERS, { enabled: discoverListingsWanted });
  const discoverListed = discoverListings.length > 0;

  const newChannelCategories = useMemo(
    () => (folded?.rankedRoster ? categoryOrder(folded).map((c) => ({ idHex: c.idHex, name: c.name })) : []),
    [folded],
  );
  const handleCreateTextChannel = useCallback(async (name: string, opts?: NewTextChannelOptions) => {
    const { channelIdHex: created } = await createChannel({
      name,
      isPrivate: opts?.isPrivate,
      accessRoleName: opts?.accessRoleName,
      view: opts?.view,
      category: opts?.category,
    });
    // A newborn Private Channel's Role is held by nobody; access is granted via the
    // Role (see handleToggleRole). Created from the settings list, it shows up there.
    if (view !== "settings") selectChannel(created);
  }, [createChannel, selectChannel, view]);

  /**
   * Re-key a private channel to exactly the members entitled TODAY — repairs
   * custody drift (keys held after revocation, suspected leaks).
   */
  const handleRotateChannelKey = useCallback(async (channelIdHex: string) => {
    if (!roster) throw new Error(t({ id: "concordPage.notReady", defaultMessage: "Not ready." }));
    const keep = memberPubkeys.filter((pk) => isEntitled(roster, ownerHex, pk, channelIdHex));
    const keepSet = new Set(keep);
    const run = () => rekeyChannel({
      channelIdHex,
      keepRecipients: keep,
      removedTargets: memberPubkeys.filter((pk) => !keepSet.has(pk)),
    });
    await (community ? withKeySettle(community.idHex, run) : run());
  }, [roster, memberPubkeys, ownerHex, rekeyChannel, community]);

  /**
   * Mint another access Role for a private channel. Entitlement is any-of, so this
   * widens who CAN be let in; it vends on its first grant.
   */
  const handleMintAccessRole = useCallback(async (channelIdHex: string, name: string) => {
    await mintAccessRole({ channelIdHex, name });
    toast({
      title: t({ id: "concordPage.accessRole.created", defaultMessage: "Access role created" }),
      description: t(
        { id: "concordPage.accessRole.grantHint", defaultMessage: "Grant \"{role}\" to give members access." },
        { role: name.trim() },
      ),
    });
  }, [mintAccessRole]);

  const rotateChannelKey = canRekeyChannel ? handleRotateChannelKey : undefined;
  const mintChannelAccessRole = canManageRoles && !folded?.rankedRoster ? handleMintAccessRole : undefined;
  const editorOps = useMemo(
    () => ({ channelRoles: channelRoleCatalog, onRotateChannelKey: rotateChannelKey, onMintAccessRole: mintChannelAccessRole }),
    [channelRoleCatalog, rotateChannelKey, mintChannelAccessRole],
  );
  const rankedControls = useRankedCategoryControls(community, canManageChannels, editorOps);

  const toastRoleToggled = (on: boolean) =>
    toast({ title: on ? t({ id: "concordPage.roles.granted", defaultMessage: "Role granted" }) : t({ id: "concordPage.roles.removed", defaultMessage: "Role removed" }) });
  const grantReview = useGrantReview({
    community,
    folded,
    me: user?.pubkey,
    rolesFor: roleIntent.rolesFor,
    toggle: async (member, roleId, on, follow, progress) =>
      (await roleIntent.toggle(member, roleId, on, (args) => setMemberRoles({ ...args, follow, progress }))) !== undefined,
    rotate: rotateChannelKey,
    onDone: toastRoleToggled,
  });

  // By-id lookup over the decoded set, for resolving inline-reply parents locally.
  const messagesById = useMemo(() => {
    const m = new Map<string, ChatMsg>();
    for (const msg of allMessages) m.set(msg.id, msg);
    return m;
  }, [allMessages]);
  // Parents older than the loaded window come from the store.
  const olderReplyParents = useConcordReplyParents(community, channel, allMessages, messagesById);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchFilters(EMPTY_SEARCH_FILTERS);
  }, []);
  const jumpFromSearch = useCallback(
    (channelIdHex: string, message: ChatMsg) => {
      closeSearch();
      jumpToMention(channelIdHex, message);
    },
    [closeSearch, jumpToMention],
  );
  // Community-wide search over the local rumor store; only fed while the bar is open.
  const {
    results: searchResults,
    isLoading: searchLoading,
    active: searching,
    historyIncomplete: searchHistoryIncomplete,
    hasMore: searchHasMore,
    loadingMore: searchLoadingMore,
    loadMore: loadMoreSearch,
  } = useConcordSearch(
    community,
    channels,
    searchOpen ? searchFilters : EMPTY_SEARCH_FILTERS,
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const ticketParam = searchParams.get("ticket");
  // Git notification deep links: wait for the activity query, focus the panel, consume the param.
  useEffect(() => {
    if (!ticketParam || openTicket) return;
    const activity = gitActivity.activities.find((item) => item.type !== "ci-run" && item.ticket.id === ticketParam);
    if (!activity || activity.type === "ci-run") return;
    setOpenTicket(activity.ticket);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("ticket");
      return next;
    }, { replace: true });
  }, [ticketParam, openTicket, gitActivity.activities, setSearchParams]);
  // Legacy `?thread=` / `?m=` links become route equivalents.
  useLegacyFocusParams(channelRoute);

  // Assigned below, once `useTimelineFocus` has run.
  const clearFocusRef = useRef<() => void>(() => {});
  const transport = useMemo(() => ({
    ...baseTransport,
    // MessageTimeline owns scroll restoration around this promise, so chat and Git
    // can't fight over the anchor. `isLoading` is NOT merged: it gates the chat
    // skeleton, and a slow Git query shouldn't hide cached chat.
    hasMore: Boolean(baseTransport.hasMore || gitActivity.hasMore),
    isLoadingOlder: Boolean(baseTransport.isLoadingOlder || gitActivity.isLoadingOlder),
    loadOlder: async () => {
      const [chatAdded, gitAdded] = await Promise.all([baseTransport.loadOlder?.() ?? Promise.resolve(0), gitActivity.loadOlder()]);
      return chatAdded + gitAdded;
    },
    // Drops `/m/` too, or the permalink would reopen the run it just left.
    returnToPresent: () => {
      baseTransport.returnToPresent?.();
      clearFocusRef.current();
    },
    openThread,
    isPinned: pins.canPin ? pins.isPinned : undefined,
    togglePin: pins.canPin ? togglePin : undefined,
  }), [baseTransport, gitActivity, openThread, pins.canPin, pins.isPinned, togglePin]);
  // Concord passes `messages: []` to ChatComposer, so it supplies the bot `user` picker itself.
  const recentAuthors = useMemo(() => authorsByRecency(transport.messages), [transport.messages]);

  // Forum presentation (CORD-03 §2 `view: "forum"`): a feed of titled posts, with
  // the plain timeline as a per-channel local alternate (untitled messages live
  // there). Same folded timeline, so flipping never refetches.
  const forumAsChat = useForumAsChatIds();
  const forumOpensAsChat = Boolean(channel && forumAsChat.has(channel.idHex));
  const presentation: "feed" | "chat" = channel && showsAsFeed(channel, forumAsChat) ? "feed" : "chat";
  const toggleForumPresentation = useCallback(() => {
    if (channel) toggleForumAsChat(channel.idHex);
  }, [channel]);

  const {
    timelineRef,
    jumpToMessage: jumpWithinChannel,
    clearMessageFocus,
    pinToPresent,
    activeId,
    toggleActive,
  } = useTimelineFocus({
    // Thread replies belong to ThreadPanel's own permalink.
    messages: baseTransport.messages,
    isLoading: Boolean(baseTransport.isLoading),
    hasMore: transport.hasMore,
    loadOlder: transport.loadOlder,
    // Search results and the forum feed replace the timeline, so neither can
    // consume a focus arrival (titled-post links are handled below).
    enabled: view === "channel" && !searching && presentation !== "feed",
  });
  clearFocusRef.current = clearMessageFocus;
  // `/m/<id>` into a forum: if it's a loaded titled post, open it as a page
  // (replacing the location); untitled messages keep the segment for the chat view.
  const routedMessageId = route?.threadRoot ? undefined : route?.messageId;
  useEffect(() => {
    if (presentation !== "feed" || !routedMessageId || !channelRoute) return;
    const root = baseTransport.messages.find((m) => m.id === routedMessageId);
    if (!root || !isTitledPost(root)) return;
    navigateTo(chatRoute({ ...channelRoute, threadRoot: root.id }), { replace: true });
  }, [presentation, routedMessageId, channelRoute, baseTransport.messages, navigateTo]);

  // `channelSyncing`: the on-screen channel's sync topic is pending or a task is
  // scoped to it, so an empty read never shows "No messages yet" mid-catch-up.
  const channelScope = channel ? `c2:${channel.idHex}` : undefined;
  const channelTopic = useSyncTopicState(channelScope);
  const channelTaskRunning = useSyncTaskInScope(channelScope);
  const channelSyncing = Boolean(channelScope && (channelTopic.status === "pending" || channelTaskRunning));
  // The serial gate (list → control sweep → fold) as "syncing" on a cold load, so
  // the pane isn't blank before a Channel exists. Scoped so a missing community
  // still reaches not-found.
  const { data: listData, isLoading: communityListLoading } = useCommunityList();
  const gateResolving = Boolean(
    !channel && communityId && (communityListLoading || (baseCommunity && !folded)),
  );
  // No live vault entry for this community: render `CommunityNoAccess`. Only once
  // the list has truly resolved — an unread or undecryptable list (slow nip44
  // signer) must not lock a member out.
  const membershipResolved = Boolean(listData && !listData.decryptFailed && !communityListLoading);
  const noAccess = Boolean(communityId && !baseCommunity && membershipResolved);
  // A catch-up stuck retrying (error/pending cycle) latches until a round settles
  // or the channel changes.
  const [channelSyncFailed, setChannelSyncFailed] = useState(false);
  useEffect(() => setChannelSyncFailed(false), [channelScope]);
  useEffect(() => {
    if (channelTopic.status === "error") setChannelSyncFailed(true);
    else if (channelTopic.status === "settled") setChannelSyncFailed(false);
  }, [channelTopic.status]);

  // Stable identities for memoized rows; `transport` is reached via a ref.
  const transportRef = useRef(transport);
  transportRef.current = transport;
  // Refuse sends while paused for non-staff (CORD-04 §8). Reads the ref for a stable identity.
  const composerCanSend = useCallback((): string | null => {
    if (communityPaused) {
      return t({ id: "concordPage.paused.cantSend", defaultMessage: "This community is paused. A moderator must resume it before anyone can post." });
    }
    // Readers collapse what a timed-out member sends while it runs (CORD-04 §8).
    if (timedOut) return t({ id: "concordPage.timedOut.cantSend", defaultMessage: "You're timed out, so you can't post here yet." });
    if (!canPost) {
      return sendDenied
        ? t({ id: "useChannel.cantSend", defaultMessage: "You can't send messages in this channel." })
        : writerKey.undecrypted
          ? t(keyUndecryptedMessage)
          : t({ id: "concordPage.composer.keyPending", defaultMessage: "Your key to post here is on its way." });
    }
    return transportRef.current.canSend?.() ?? null;
  }, [communityPaused, timedOut, canPost, sendDenied, writerKey.undecrypted]);

  // What stands in for a composer this member can't post through: the Channel's, a thread's, a post's.
  const postNotice = !user || !channel
    ? undefined
    : timedOut
      ? intl.formatMessage({ id: "concordPage.timedOut.cantSend", defaultMessage: "You're timed out, so you can't post here yet." })
      : canPost
        ? undefined
        : sendDenied
          ? intl.formatMessage({ id: "useChannel.cantSend", defaultMessage: "You can't send messages in this channel." })
          : writerKey.undecrypted
            ? intl.formatMessage(keyUndecryptedMessage)
            : intl.formatMessage({ id: "concordPage.composer.keyPending", defaultMessage: "Your key to post here is on its way." });

  const forumChannel = channel ? folded?.channels.get(channel.idHex) : undefined;
  const forum = useMemo(() => forumSettings(forumChannel?.metadata), [forumChannel]);
  const managesPosts = Boolean(user && channel && folded && managesThreads(folded, user.pubkey, channel.idHex));
  const postableTags = useMemo(() => (managesPosts ? forum.tags : forum.tags.filter((tag) => !tag.moderated)), [managesPosts, forum]);

  // What stands in for a thread's or a post's comment box: commenting takes its own permission, and an open post.
  const threadLocked = Boolean(threadRoot && posts.get(threadRoot.id)?.locked) && !managesPosts;
  const commentNotice = !user || !channel
    ? undefined
    : timedOut
      ? postNotice
      : threadLocked
        ? intl.formatMessage({ id: "concordPage.postLocked", defaultMessage: "This post is locked, so it takes no new comments." })
        : canComment
          ? undefined
          : folded && !mayCommentIn(folded, user.pubkey, channel.idHex)
            ? intl.formatMessage({ id: "useChannel.cantComment", defaultMessage: "You can't comment in this channel." })
            : writerKey.undecrypted
              ? intl.formatMessage(keyUndecryptedMessage)
              : intl.formatMessage({ id: "concordPage.composer.keyPending", defaultMessage: "Your key to post here is on its way." });

  // The reader's own choice, else the order the Forum opens to.
  const [chosenSort, setForumSort] = useLocalStorage<ForumSort | "">("armada:concord-forum-sort", "");
  const forumSort = chosenSort || forum.sort;
  // The reader's own layout per Forum, else the one it opens to.
  const [chosenLayouts, setChosenLayouts] = useLocalStorage<Record<string, ForumLayout>>("armada:concord-forum-layout", {});
  const forumLayout = (channel && chosenLayouts[channel.idHex]) ?? forum.layout;
  const setForumLayout = (layout: ForumLayout) => {
    if (channel) setChosenLayouts((prev) => ({ ...prev, [channel.idHex]: layout }));
  };
  const lockPost = useCallback((post: ChatMsg, locked: boolean) => {
    changePost(post, { locked }).catch((e: unknown) => {
      toast({
        title: t({ id: "postEditDialog.failed", defaultMessage: "Couldn't change the post." }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    });
  }, [changePost]);
  const [editingPost, setEditingPost] = useState<ChatMsg | null>(null);
  useEffect(() => setEditingPost(null), [channel?.idHex]);
  // A poll's title stays, so its post has only tags to change.
  const mayEditPost = (post: ChatMsg) =>
    canWrite && (managesPosts || post.pubkey === user?.pubkey) && (postableTags.length > 0 || !isPollPost(post));
  const [newPostOpen, setNewPostOpen] = useState(false);
  useEffect(() => setNewPostOpen(false), [channel?.idHex]);
  // Titled roots of the loaded window, pinned first, then `forumSort`. Uses
  // `pins.isPinned` directly: everyone sees pins.
  const { messages: topLevelMessages, threadRepliesFor } = baseTransport;
  const feedPosts = useMemo<ForumPost[]>(
    () =>
      presentation !== "feed"
        ? NO_POSTS
        : forumPosts(
            topLevelMessages,
            (id) => threadRepliesFor?.(id) ?? EMPTY_REPLIES,
            { sort: forumSort, isPinned: pins.isPinned, viewOf: (id) => posts.get(id) },
          ),
    [presentation, topLevelMessages, threadRepliesFor, forumSort, pins.isPinned, posts],
  );
  // "New" per post uses the Threads tab's stamp (`c2t:<rootId>`), never for own words.
  // Subscribed to these posts' stamps only, not every read anywhere.
  const { getLastRead: lastReadOf } = useReadStateActions();
  const postsReadSig = useReadStateSelect(useCallback((map: ReadStateMap) => {
    let sig = "";
    for (const post of feedPosts) sig += `${map[concordThreadReadKey(post.root.id)] ?? 0},`;
    return sig;
  }, [feedPosts]));
  const isPostNew = useCallback(
    (post: ForumPost) =>
      (void postsReadSig,
      post.lastActivityBy !== user?.pubkey &&
      post.lastActivityAt > lastReadOf(concordThreadReadKey(post.root.id))),
    [postsReadSig, lastReadOf, user?.pubkey],
  );
  const openPost = useCallback(
    (post: ForumPost) => {
      // Opening consumes the activity; the thread panel keeps advancing it.
      markThreadRead(post.root.id, post.lastActivityAt);
      openThread(post.root);
    },
    [markThreadRead, openThread],
  );
  const handleCreatePost = useCallback(
    async (title: string, content: string, tags: string[][]) => {
      // One kind-9 with the title as `subject`, plus the composer's tags (same drops as handleSend).
      const extraTags = tags.filter(([name]) => name !== "h" && name !== "e" && name !== "q");
      await send({ content, extraTags: [...subjectTags(title), ...extraTags] });
      setNewPostOpen(false);
      clearMessageFocus();
    },
    [send, clearMessageFocus],
  );
  const { editingId, startEditing, cancelEditing, handleEditSubmit, editLast } = useChatEditing({
    edit: (original, content, emoji) => transport.editMessage?.(original, content, emoji),
    messages: transport.messages,
    isPending: (id) => transport.sendStatusFor?.(id) !== undefined,
    self: user?.pubkey,
    textEffects: true,
  });

  // Keep the open thread's read stamp advancing as replies land. Visibility-gated.
  const threadRootId = threadRoot?.id;
  useEffect(() => {
    if (!user || !threadRootId || covered) return;
    const replies = transport.threadRepliesFor?.(threadRootId) ?? EMPTY_REPLIES;
    const latest = replies.length > 0 ? replies[replies.length - 1].created_at : threadRoot?.created_at ?? 0;
    if (latest <= 0) return;
    const stamp = () => {
      if (!isReadingNow()) return;
      markThreadRead(threadRootId, latest);
    };
    stamp();
    return onReadingResumed(stamp);
  }, [user, threadRootId, threadRoot?.created_at, transport, markThreadRead, covered]);

  const moderation = useModeration(community, memberPubkeys);

  // Stable member-panel callbacks for memoized MemberRows, delegating through a
  // ref written each render (never invoked on a guard-returned render).
  const memberOpsRef = useRef<{
    setRole: (pk: string, roles: string[]) => Promise<void>;
    toggleRole: (pk: string, roleId: string, on: boolean) => Promise<void>;
    kick: (pk: string) => void;
    unban: (pk: string) => void;
  } | null>(null);
  const handleSetRoleStable = useCallback((pk: string, roles: string[]) => memberOpsRef.current?.setRole(pk, roles), []);
  const handleToggleRoleStable = useCallback(
    (pk: string, roleId: string, on: boolean) => memberOpsRef.current?.toggleRole(pk, roleId, on),
    [],
  );
  const handleUnbanMember = useCallback((pk: string) => memberOpsRef.current?.unban(pk), []);
  const openAddMembers = useCallback(() => setAddMembersOpen(true), []);
  const closeMembers = useCallback(() => setMembersOpen(false), [setMembersOpen]);
  const openInvite = useCallback(() => setInviteOpen(true), []);

  // Moderate a person from wherever they were clicked, gated like the message menu.
  // Every chat row consumes this, so it depends only on identity-stable inputs (not
  // `moderation`, a fresh object per render) and hands back one array per pubkey.
  const bannedHere = moderation.banned;
  const canRekeyHere = moderation.canRekey;
  const memberActionsValue = useMemo<MemberActionsValue>(() => {
    const actionsCache = new Map<string, MemberActionItem[]>();
    const pickerCache = new Map<string, MemberRolePicker | undefined>();
    const buildActions = (pubkey: string): MemberActionItem[] => {
      if (!user) return NO_MEMBER_ACTIONS;
      const out: MemberActionItem[] = [];
      // A Nickname, one's own included (CORD-04 §10).
      if (standing.mayNickname(pubkey)) {
        out.push({
          id: "nickname",
          label: intl.formatMessage({ id: "concordPage.member.nickname", defaultMessage: "Edit community profile" }),
          icon: Tag,
          onSelect: () => setNicknameTarget(pubkey),
        });
      }
      if (pubkey === user.pubkey) return out.length > 0 ? out : NO_MEMBER_ACTIONS;
      // Tier moves first: the card is where anyone clicked lands, poster or not.
      if (canManageRoles && roster) {
        const current = stockTierOf(roster, pubkey);
        for (const tier of tierMoves(roster, user.pubkey, ownerHex, pubkey)) {
          out.push(
            tier === "admin"
              ? {
                id: "make-admin",
                label: intl.formatMessage({ id: "concordPage.member.makeAdmin", defaultMessage: "Make admin" }),
                icon: Crown,
                section: "rank",
                confirm: tierChangeConfirm("concord", "admin"),
                onSelect: () => void handleSetRoleStable(pubkey, ["admin"]),
              }
              : tier === "moderator"
                ? {
                  id: "make-moderator",
                  label: current === "admin" ? intl.formatMessage({ id: "concordPage.member.demoteToModerator", defaultMessage: "Demote to moderator" }) : intl.formatMessage({ id: "concordPage.member.makeModerator", defaultMessage: "Make moderator" }),
                  icon: Shield,
                  section: "rank",
                  confirm: tierChangeConfirm("concord", current === "admin" ? "demote" : "moderator"),
                  onSelect: () => void handleSetRoleStable(pubkey, ["moderator"]),
                }
                : {
                  id: "remove-tier",
                  label: current === "admin" ? intl.formatMessage({ id: "concordPage.member.removeAdmin", defaultMessage: "Remove admin" }) : intl.formatMessage({ id: "concordPage.member.removeModerator", defaultMessage: "Remove moderator" }),
                  icon: ShieldOff,
                  section: "rank",
                  confirm: tierChangeConfirm("concord", "remove"),
                  onSelect: () => void handleSetRoleStable(pubkey, []),
                },
          );
        }
      }
      if (canKickAny && roster && canActOnMember(roster, user.pubkey, ownerHex, pubkey, Permissions.KICK)) {
        out.push({
          id: "kick",
          label: intl.formatMessage({ id: "concordPage.member.kick", defaultMessage: "Kick" }),
          icon: UserMinus,
          destructive: true,
          // The confirm dialog, not an instant kick: easy to hit by accident.
          onSelect: () => setKickTarget(pubkey),
        });
      }
      if (standing.mayTimeout(pubkey)) {
        const running = timeoutRunning(standing.timeouts.get(pubkey), clockNowMs());
        out.push(running
          ? { id: "lift-timeout", label: intl.formatMessage({ id: "concordPage.member.liftTimeout", defaultMessage: "Remove timeout" }), icon: Timer, onSelect: () => void standing.timeout(pubkey, 0).catch(() => undefined) }
          : { id: "timeout", label: intl.formatMessage({ id: "concordPage.member.timeout", defaultMessage: "Time out" }), icon: Timer, destructive: true, onSelect: () => setTimeoutTarget(pubkey) });
      }
      if (bannedHere.has(pubkey)) {
        // A banned member's old messages outlive their roster row.
        if (canBanAny) {
          out.push({ id: "unban", label: intl.formatMessage({ id: "concordPage.member.unban", defaultMessage: "Unban" }), icon: ShieldOff, onSelect: () => handleUnbanMember(pubkey) });
        }
      } else if (canBanAny && roster && canActOnMember(roster, user.pubkey, ownerHex, pubkey, Permissions.BAN)) {
        out.push({
          id: "ban",
          // A Private ban rotates keys unless someone ELSE holds a live link.
          label: folded && canRekeyHere && !hasForeignLiveLinks(folded, user.pubkey, pubkey) ? intl.formatMessage({ id: "concordPage.member.banLockOut", defaultMessage: "Ban & lock out" }) : intl.formatMessage({ id: "concordPage.member.ban", defaultMessage: "Ban" }),
          icon: Ban,
          destructive: true,
          onSelect: () => setBanTarget(pubkey),
        });
      }
      return out.length > 0 ? out : NO_MEMBER_ACTIONS;
    };
    // The Roles picker on the card too, only if some role is assignable.
    const buildPicker = (pubkey: string): MemberRolePicker | undefined => {
      if (!canManageRoles || !roleCatalog?.some((r) => r.assignable) || !canEditMemberRoles(pubkey)) return undefined;
      return {
        catalog: roleCatalog,
        heldRoleIds: intendedRolesFor(pubkey),
        isToggling: isRoleTogglePending,
        onToggle: handleToggleRoleStable,
      };
    };
    return {
      actionsFor: (pubkey: string) => {
        let hit = actionsCache.get(pubkey);
        if (!hit) actionsCache.set(pubkey, (hit = buildActions(pubkey)));
        return hit;
      },
      rolePickerFor: (pubkey: string) => {
        if (!pickerCache.has(pubkey)) pickerCache.set(pubkey, buildPicker(pubkey));
        return pickerCache.get(pubkey);
      },
    };
  }, [
    user, canKickAny, canBanAny, bannedHere, canRekeyHere, handleUnbanMember, folded, roster, ownerHex, handleSetRoleStable,
    canManageRoles, roleCatalog, canEditMemberRoles, intendedRolesFor, isRoleTogglePending, handleToggleRoleStable, intl, standing,
  ]);

  const suppressChannelClick = channelDrag.shouldSuppressClick;
  // Read at click time so the rows' handler keeps its identity.
  const voiceJoinRef = useRef({ channels, join: handleJoinVoice });
  voiceJoinRef.current = { channels, join: handleJoinVoice };
  const handleSelectChannel = useCallback(
    (idHex: string) => {
      // Swallow the click the browser synthesizes after a drag's pointerup.
      if (suppressChannelClick()) return;
      selectChannel(idHex);
      setChannelsOpen(false);
      // A voice channel joins its call on click, as on Discord.
      const picked = voiceJoinRef.current.channels.find((c) => c.idHex === idHex);
      if (picked?.view === "voice") void voiceJoinRef.current.join(picked, null);
    },
    [suppressChannelClick, selectChannel],
  );
  const handleOpenChannelChat = useCallback(
    (idHex: string) => {
      selectChannel(idHex);
      setChannelsOpen(false);
    },
    [selectChannel],
  );
  const handleSetCategory = useCallback(
    (idHex: string, category: string | undefined) => void fileChannel(idHex, category),
    [fileChannel],
  );
  const handleNewCategory = useCallback(
    (c: Channel) => setCategoryPrompt({ channels: [c], initial: "" }),
    [],
  );
  const [duplicating, setDuplicating] = useState<Channel | null>(null);
  const handleDuplicate = useCallback((c: Channel) => setDuplicating(c), []);
  const runDuplicate = async (source: Channel, name: string) => {
    const made = await duplicateChannel({ sourceIdHex: source.idHex, name });
    // On the legacy Roster the copy's readers are the original's, let in by its access Role.
    const roleId = made.accessRoleId;
    let left = 0;
    if (roleId) {
      for (const pk of made.readers) {
        await setMemberRoles({ member: pk, roleIds: [...roleIntent.rolesFor(pk), roleId] }).catch((e: unknown) => {
          left++;
          logSync("control", `a reader of #${source.name} isn't let into the copy: ${e instanceof Error ? e.message : String(e)}`);
        });
      }
    }
    selectChannel(made.channelIdHex);
    // The copy stands, so the dialog closes on it and what didn't reach it is said here.
    if (made.partial || left > 0) {
      toast({
        title: made.partial ?? t({ id: "concordPage.duplicate.readersLeft", defaultMessage: "{count, plural, one {# reader} other {# readers}} of #{name} couldn't be let into the copy." }, { count: left, name: source.name }),
        variant: "destructive",
      });
    }
  };

  const publishTyping = useTypingPublisher(community, channel, allMessages);
  const typingPubkeys = useTyping(community, channel, allMessages);

  // Revisits are the common switch: the last few channels' timelines stay mounted,
  // hidden and frozen, so coming back updates rows in place instead of mounting and
  // laying out every one again. Each keeps its own handle; `timelineRef` follows the shown one.
  const timelineHandles = useRef(new Map<string, RefObject<MessageTimelineHandle | null>>());
  const timelineHandleFor = (id: string) => {
    let handle = timelineHandles.current.get(id);
    if (!handle) timelineHandles.current.set(id, (handle = createRef<MessageTimelineHandle | null>() as RefObject<MessageTimelineHandle | null>));
    return handle;
  };
  const liveTimeline = presentation === "feed" ? null : (
  <ScopedTimeline key={channel?.idHex ?? ""} scope={appScope}>
  <MessageTimeline
    key={channel?.idHex ?? ""}
    transport={transport}
    entries={mixedEntries}
    newDividerId={newDividerId}
    renderEntry={(entry, relatedEntries) => isGitTimelineEntry(entry) ? <GitTimelineRow entry={entry} onOpen={openChannelTicket} related={relatedEntries} /> : entry.type === "dm-timer" ? <TimerNotice author={entry.author} seconds={entry.seconds} self={user?.pubkey} /> : entry.type === "banned-hidden" ? <BannedHiddenNotice count={entry.count} authors={entry.authors} /> : entry.type === "member-joined" ? <MemberJoinedNotice members={entry.members} /> : null}
    handleRef={timelineHandleFor(channel?.idHex ?? "")}
    syncing={channelSyncing || gateResolving}
    syncFailed={channelSyncFailed}
    className="flex-1 min-h-0"
    emptyState={
      // Only once a channel has resolved. A decode dead-end (wraps
      // pulled, none opened) is distinct from "empty".
      channel ? (
        channelDecodeDeadEnd(channel.idHex) ? (
          <p className="px-2 py-8 text-center text-sm text-muted-foreground">
            <FormattedMessage id="concordPage.timeline.undecryptable" defaultMessage="There are messages here, but they can't be decrypted with the keys this device holds yet. They should become readable once the next key update from the community reaches you." />
          </p>
        ) : (
          <p className="px-2 py-8 text-center text-sm text-muted-foreground">
            <FormattedMessage id="concordPage.timeline.empty" defaultMessage="No messages yet. Only members can read this channel." />
          </p>
        )
      ) : undefined
    }
    renderMessage={(msg, continuation) => {
      const replyId = getQuoteReplyToId(msg);
      return (
      <ConcordChatMessage
        key={msg.id}
        event={msg}
        title={subjectOf(msg)}
        permalink={permalink}
        reactions={reactionsFor(msg.id)}
        zaps={transport.zapsFor?.(msg.id)}
        onSendZap={config.zapsEnabled ? transport.sendZap : undefined}
        onSendOnchainZap={config.zapsEnabled ? transport.sendOnchainZap : undefined}
        poll={transport.pollFor?.(msg.id)}
        calendar={transport.calendarFor?.(msg.id)}
        replies={transport.threadRepliesFor?.(msg.id) ?? EMPTY_REPLIES}
        continuation={continuation}
        canWrite={transport.canWrite}
        canReact={transport.canReact !== false}
        canModerate={transport.canModerate}
        everyoneMention={Boolean(transport.mentionsEveryone?.(msg))}
        isPinned={Boolean(transport.isPinned?.(msg.id))}
        onTogglePin={transport.togglePin}
        sendStatus={transport.sendStatusFor?.(msg.id)}
        active={activeId === msg.id}
        onToggleActive={toggleActive}
        onOpenThread={onOpenThreadCb}
        onReply={canWrite && canPost ? setReplyTo : undefined}
        replyToId={replyId}
        replyParent={replyId ? (messagesById.get(replyId) ?? olderReplyParents.get(replyId)) : undefined}
        onJumpToReply={jumpWithinChannel}
        onDelete={transport.deleteMessage}
        onRetry={transport.retry}
        onDiscard={transport.discard}
        isEditing={editingId === msg.id}
        onEdit={canWrite ? startEditing : undefined}
        onEditSubmit={handleEditSubmit}
        onEditCancel={cancelEditing}
      />
      );
    }}
  />
  </ScopedTimeline>
  );
  const keptTimelines = useKeptTimelines(channel?.idHex, liveTimeline, (id) => timelineHandles.current.delete(id));
  useLayoutEffect(() => {
    timelineRef.current = (channel && timelineHandles.current.get(channel.idHex)?.current) || null;
  });

  // The composer's handlers keep one identity, so a page render (several per message
  // that arrives) doesn't re-render the composer under the reader's typing.
  const handleSendRef = useRef<(content: string, tags: string[][]) => Promise<void>>(async () => undefined);
  const sendFromComposer = useStableCallback((content: string, tags: string[][]) => handleSendRef.current(content, tags));
  const cancelReply = useCallback(() => setReplyTo(undefined), []);

  // Esc closes the open channel, unless something nearer claimed it: an overlay,
  // a field with text in it, a thread or ticket beside the chat.
  const canCloseChannel = autoSelectChannel && view === "channel" && Boolean(channel) && !threadRoot && !openTicket && !covered;
  useEffect(() => {
    if (!canCloseChannel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (escapeClaimedElsewhere()) return;
      closeChannel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canCloseChannel, closeChannel]);

  if (!communityId) return <Navigate to="/" replace />;
  // Render NOTHING of the community to a non-member; placed before all of it.
  if (noAccess) {
    // Landed here by the `/` redirect: try the next rail item instead.
    const homeSkipped = homeSkippedOf(location.state);
    if (homeSkipped && !homeSkipped.includes(communityId)) {
      const state: HomeLandingState = { homeSkipped: [...homeSkipped, communityId] };
      return <Navigate to="/" replace state={state} />;
    }
    return <CommunityNoAccess communityId={communityId} />;
  }

  const handleSend = async (content: string, tags: string[][]): Promise<void> => {
    // Composer tags are sealed verbatim; `h` and stray `e` always dropped. INLINE
    // replies keep NIP-C7 `q` (+ `p`); thread replies use `sendThreadReply` (kind 1111).
    const isReply = Boolean(replyTo);
    const extraTags = tags.filter(([name]) =>
      name !== "h" && name !== "e" && (isReply || name !== "q"),
    );
    // Sending means "I'm at the present": follow the newest message, leaving a detached
    // run or scrolled-up history, before the seal (a bunker's can take seconds).
    pinToPresent();
    await send({ content, extraTags });
    setReplyTo(undefined);
  };
  handleSendRef.current = handleSend;


  const handleLeave = async () => {
    try {
      await leave();
      navigateTo("/");
    } catch (e) {
      toast({
        title: t({ id: "concordPage.leave.failed", defaultMessage: "Couldn't leave" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    }
  };

  const handleDissolve = async () => {
    let missed: RetirementOutcome | undefined;
    try {
      await dissolve({
        retire: async () => {
          missed = await retireLinks();
        },
      });
      // Internal navigation home, not a reload: `dissolve` marks it dissolved first,
      // which keeps an active call alive (see useCallSync). One toast either way.
      if (missed?.retry) {
        showRetirementMiss(missed);
      } else {
        toast({ title: t({ id: "concordPage.dissolve.done", defaultMessage: "Community dissolved" }) });
      }
      navigateTo("/");
    } catch (e) {
      toast({ title: t({ id: "concordPage.dissolve.failed", defaultMessage: "Couldn't dissolve" }), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    }
  };

  const handleToggleRole = async (pubkey: string, roleId: string, on: boolean) => {
    if (on && !roleIntent.rolesFor(pubkey).includes(roleId) && roleIntent.rolesFor(pubkey).length >= MAX_ROLES_PER_MEMBER) {
      toast({
        title: t({ id: "concordPage.roles.limitReached", defaultMessage: "Role limit reached" }),
        description: t(
          { id: "concordPage.roles.limitDescription", defaultMessage: "A member holds at most {max} roles." },
          { max: MAX_ROLES_PER_MEMBER },
        ),
        variant: "destructive",
      });
      return;
    }
    // A toggle that changes what the member can see or do is reviewed first, and written from there.
    if (grantReview.ask(pubkey, roleId, on)) return;
    try {
      // Composes on this client's last intent and ignores repeats in flight. The
      // Grant settles the Channel keys it moves before it resolves (`settledWrite`).
      const published = await roleIntent.toggle(pubkey, roleId, on);
      if (!published) return; // already in flight
      toastRoleToggled(on);
    } catch (e) {
      toast({ title: t({ id: "concordPage.roles.changeFailed", defaultMessage: "Couldn't change roles" }), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    }
  };

  const handleSetRole = async (pubkey: string, roles: string[]) => {
    const tier = roles.includes("admin") ? ("admin" as const) : roles.includes("moderator") ? ("moderator" as const) : null;
    try {
      await setTier({ member: pubkey, tier });
      toast({
        title:
          tier === "admin"
            ? t({ id: "concordPage.tier.madeAdmin", defaultMessage: "Made admin" })
            : tier === "moderator"
              ? t({ id: "concordPage.tier.madeModerator", defaultMessage: "Made moderator" })
              : t({ id: "concordPage.roles.removed", defaultMessage: "Role removed" }),
      });
    } catch (e) {
      toast({ title: t({ id: "concordPage.tier.changeFailed", defaultMessage: "Couldn't change role" }), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    }
  };

  // This render's closures for the memberOpsRef wrappers (render-time ref write, as in ui/avatar.tsx).
  memberOpsRef.current = {
    setRole: handleSetRole,
    toggleRole: handleToggleRole,
    kick: (pk: string) => void moderation.kick({ target: pk }).catch(() => {}),
    unban: (pk: string) => void moderation.unban({ target: pk }).catch(() => {}),
  };

  // A ban rotates keys unless someone ELSE holds a live link (it'd be stranded).
  // Judged as-of after the ban.
  const banWillRotate =
    banTarget !== null && !!folded && !!user && !hasForeignLiveLinks(folded, user.pubkey, banTarget) &&
    moderation.canRekey;

  const runBan = async (
    targets: string[],
    onPhase: (phase: BanPhase) => void,
    onStripProgress: (done: number, total: number) => void,
    onRekeyProgress: (progress: RefoundProgress) => void,
  ) => {
    const { rekeyed, publicBan } = await moderation.banMany({ targets, onPhase, onStripProgress, onRekeyProgress });
    if (rekeyed || publicBan) {
      toast({
        title: t({ id: "concordPage.ban.done", defaultMessage: "Member banned" }),
        description: t({ id: "concordPage.ban.silenced", defaultMessage: "They are silenced for everyone in this community." }),
      });
    } else {
      toast({
        title: t({ id: "concordPage.ban.done", defaultMessage: "Member banned" }),
        description: t({ id: "concordPage.ban.rotationIncomplete", defaultMessage: "Added to the banlist; key rotation didn't complete (you can retry)." }),
      });
    }
  };

  const runKick = async (targets: string[], onProgress: (done: number, total: number) => void) => {
    const result = await moderation.kickMany({ targets, onProgress });
    if (result.failed.length === 0) {
      toast({
        title: t({ id: "concordPage.kick.done", defaultMessage: "Member kicked" }),
        description: t({ id: "concordPage.kick.description", defaultMessage: "They're off the member list, but can rejoin from an invite." }),
      });
    }
    return result;
  };

  // A standalone rotation strands other creators' live links; warned, not vetoed.
  const rotateStrandsForeignLinks = Boolean(folded && user && hasForeignLiveLinks(folded, user.pubkey));

  // A pre-split epoch (no control_pk): the next Refounding mints the split (CORD-06 §3).
  const legacyControl = Boolean(community && !community.controlPk);
  // The banner asks the owner alone: two staff upgrading at once each keep their own new
  // root and split the community. Other staff still have the menu's Upgrade security.
  const offerUpgrade = Boolean(user && user.pubkey === ownerHex && legacyControl && moderation.canRotateKeys && !dissolved);

  const runRotateKeys = async (onProgress: (progress: RefoundProgress) => void) => {
    const upgrading = legacyControl;
    await moderation.rotateKeys({ onProgress });
    toast(
      upgrading
        ? { title: t({ id: "concordPage.upgrade.done", defaultMessage: "Security upgraded" }) }
        : {
            title: t({ id: "concordPage.rotate.done", defaultMessage: "Community keys rotated" }),
            description: t({ id: "concordPage.rotate.description", defaultMessage: "Everyone still in the community keeps access. The previous keys can't read new messages." }),
          },
    );
  };

  const renderChannelRow = (c: Channel, draggable = true) => {
    if (!community) return null;
    const index = renderedIndexOf.get(c.idHex) ?? 0;
    const inCall = Boolean(activeCall?.concord && activeCall.concord.channel.idHex === c.idHex);
    const dragged = channelDrag.sourceIdHex === c.idHex;
    const armed = channelDrag.armedIdHex === c.idHex;
    return (
      <div
        key={c.idHex}
        data-ch-slot={draggable || undefined}
        data-ch-index={draggable ? index : undefined}
        data-ch-category={draggable ? ((rankedNames ? c.categoryId : c.category) ?? "") : undefined}
        onPointerDown={draggable ? channelDrag.onPointerDown(c.idHex) : undefined}
        // `touch-none` while draggable, or Chrome claims the drag as a pan
        // (pointercancel). On touch only an armed row drags; the rest scroll natively.
        className={cn("relative", canManageChannels && (!isTouchDevice || armed) && "touch-none")}
      >
      {/* Keep the dragged row mounted (invisible): unmounting the touched node makes Chrome cancel the gesture. */}
      <span className={cn("contents", dragged && "invisible")}>
      <ChannelRow
        community={community}
        channel={c}
        active={Boolean(view === "channel" && channel && channel.idHex === c.idHex)}
        inCall={inCall}
        me={user?.pubkey}
        unread={unreadByChannel[c.idHex]}
        onSelect={handleSelectChannel}
        onOpenChat={handleOpenChannelChat}
        onJoinVoice={onRowJoinVoice}
        categories={categoryPicklist}
        onSetCategory={canManageChannels ? handleSetCategory : undefined}
        onNewCategory={handleNewCategory}
        onMove={draggable && canManageChannels && isTouchDevice ? channelDrag.arm : undefined}
        onEdit={rankedControls.editChannel}
        onPermissions={rankedControls.openChannelPermissions}
        onDuplicate={canManageChannels ? handleDuplicate : undefined}
        voiceOnlyCalls={rankedControls.ranked}
      />
      </span>
      {dragged && (
        <span className="pointer-events-none absolute inset-x-0 inset-y-px clip-hairline-lg [--edge:var(--primary)/0.5] [--fill:var(--primary)/0.05] [--fill-hover:var(--primary)/0.05]" />
      )}
      {/* Armed for a touch move: strong enough to read as a mode, not a hover. */}
      {armed && !dragged && (
        <span className="pointer-events-none absolute inset-x-0 inset-y-px clip-hairline-lg animate-pulse [--edge:var(--primary)] [--fill:var(--primary)/0.18] [--fill-hover:var(--primary)/0.18]" />
      )}
      {armed && !dragged && (
        <GripVertical
          aria-label={intl.formatMessage({ id: "concordPage.channelRow.dragToMove", defaultMessage: "Drag to move" })}
          className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 size-4 text-primary"
        />
      )}
      </div>
    );
  };

  // The one channel column (mobile and desktop) carries the drag container ref.
  const channelList = (onNavigate?: () => void, className?: string) => (
    <ChannelSidebarView
      scrollRef={channelDrag.attachColumn}
      className={className ?? (onNavigate ? "flex-1" : "hidden sidebar:flex")}
      title={community?.name ?? "…"}
      titleMenu={{
        open: communityMenuOpen,
        onToggle: () => community && setCommunityMenuOpen((v) => !v),
        label: intl.formatMessage({ id: "concordPage.communityMenu.label", defaultMessage: "Community menu" }),
        disabled: !community || previewing,
      }}
      titleExpansion={
        community ? (
          <SidebarHeaderMenu open={communityMenuOpen} onOpenChange={setCommunityMenuOpen} underBanner={!!folded?.metadata?.banner}>
                {[
                {
                  show: true,
                  icon: <Info className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.about", defaultMessage: "About" }),
                  onClick: () => setAboutOpen(true),
                },
                {
                  show: Object.keys(unreadByChannel).length > 0,
                  icon: <CheckCheck className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.markAllRead", defaultMessage: "Mark all as read" }),
                  onClick: markAllChannelsRead,
                },
                {
                  // Settings and every moderation pane, one entry; also closes the mobile drawer.
                  show: true,
                  icon: <Settings className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.manage", defaultMessage: "Manage community" }),
                  onClick: () => {
                    // Desktop opens the first section beside the sidebar's list; phones the list.
                    selectPane(autoSelectChannel ? firstModerationPane(moderationAccess) ?? "settings" : "manage");
                    setChannelsOpen(false);
                  },
                },
                {
                  show: !!user && !dissolved,
                  icon: <UserPlus className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.invitePeople", defaultMessage: "Invite people" }),
                  onClick: () => setInviteOpen(true),
                },
                {
                  // The member card's own-name path, reached without finding oneself in the roster.
                  show: !!user && !dissolved && standing.mayNickname(user.pubkey),
                  icon: <Tag className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.nickname", defaultMessage: "Edit my community profile" }),
                  onClick: () => user && setNicknameTarget(user.pubkey),
                },
                {
                  // Only a listed community has anything to boost.
                  show: !!user && !dissolved && discoverListed,
                  icon: <Gem className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.boost", defaultMessage: "Boost" }),
                  onClick: () => setCommunityDiscoverOpen(true),
                },
                {
                  // Listing publishes the secret link, so owner/admin only.
                  show: iAmAdminOrOwner && !dissolved,
                  icon: <Megaphone className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.shareToDiscover", defaultMessage: "Share to Discover" }),
                  onClick: () => setShareDiscoverOpen(true),
                },
                {
                  show: canManageChannels && !dissolved,
                  icon: <Plus className="size-4" />,
                  label: intl.formatMessage({ id: "concordPage.communityMenu.createChannel", defaultMessage: "Create channel" }),
                  onClick: () => setCreatingChannel(true),
                },
              ]
              .filter((i) => i.show)
              .map((i) => (
                <SidebarMenuItem
                  key={i.label}
                  icon={i.icon}
                  onClick={() => {
                    i.onClick();
                    setCommunityMenuOpen(false);
                  }}
                >
                  {i.label}
                </SidebarMenuItem>
              ))}
              {communityMuteKey && (
                <MutePanelItems
                  until={communityMutedUntil}
                  muteLabel={intl.formatMessage({ id: "concordPage.communityMenu.mute", defaultMessage: "Mute community" })}
                  unmuteLabel={intl.formatMessage({ id: "concordPage.communityMenu.unmute", defaultMessage: "Unmute community" })}
                  onMute={(until) => mute(communityMuteKey, until)}
                  onUnmute={() => unmute(communityMuteKey)}
                  onDone={() => setCommunityMenuOpen(false)}
                />
              )}
              {user && (
                <>
                  <SidebarMenuSeparator />
                  {moderation.canRotateKeys && !dissolved && (
                    <SidebarMenuItem
                      destructive
                      disabled={moderation.isRotatingKeys}
                    onClick={() => {
                        setRotateKeysOpen(true);
                        setCommunityMenuOpen(false);
                      }}
                    >
                      {legacyControl ? <ShieldAlert className="size-4" /> : <KeyRound className="size-4" />}
                      {legacyControl ? (
                        <FormattedMessage id="concordPage.communityMenu.upgradeSecurity" defaultMessage="Upgrade security" />
                      ) : (
                        <FormattedMessage id="concordPage.communityMenu.rotateKeys" defaultMessage="Rotate community keys" />
                      )}
                    </SidebarMenuItem>
                  )}
                  <SidebarMenuItem
                    destructive
                    disabled={isLeaving}
                    onClick={() => {
                      handleLeave();
                      setCommunityMenuOpen(false);
                    }}
                  >
                    <LogOut className="size-4" />
                    {dissolved
                      ? intl.formatMessage({ id: "concordPage.communityMenu.remove", defaultMessage: "Remove community" })
                      : intl.formatMessage({ id: "concordPage.communityMenu.leave", defaultMessage: "Leave community" })}
                  </SidebarMenuItem>
                  {iAmOwner && !dissolved && (
                    <SidebarMenuItem
                      destructive
                      onClick={() => {
                        setConfirmingDissolve(true);
                        setCommunityMenuOpen(false);
                      }}
                    >
                      <Trash2 className="size-4" />
                      <FormattedMessage id="concordPage.communityMenu.dissolve" defaultMessage="Dissolve community" />
                    </SidebarMenuItem>
                  )}
                </>
              )}
          </SidebarHeaderMenu>
        ) : undefined
      }
      banner={folded?.metadata?.banner ? <Banner banner={folded.metadata.banner} /> : undefined}
      addChannelLabel={user && community && canManageChannels ? intl.formatMessage({ id: "concordPage.addChannel", defaultMessage: "Add channel" }) : undefined}
      onAddChannel={user && community && canManageChannels ? () => setCreatingChannel((v) => !v) : undefined}
      addChannelOpen={creatingChannel}
      footer={<SidebarFooter />}
      // Desktop: while a Manage community section is open, the sidebar lists the sections
      // (as Settings' does) instead of the channels; back returns to the last channel.
      list={autoSelectChannel && managedPane && communityId ? (
        <ModerationNav
          pane={managedPane}
          access={moderationAccess}
          settingsTab={settingsTab}
          onSettingsTab={setSettingsTab}
          onSelect={selectPane}
          onBack={() => navigateTo(chatRoute({ kind: "concord", communityId }))}
        />
      ) : undefined}
      preChannels={
        user && community ? (
          <>
            {/* It opens Safety, so only for those who can open it. */}
            {moderationAccess.safety && <SuspiciousActivityBanner community={community} channels={channels} folded={folded} onOpen={() => selectPane("safety")} />}
            {offerUpgrade && <LegacyControlBanner key={community.idHex} communityIdHex={community.idHex} onUpgrade={openRotateKeys} />}
            {!dissolved && <VerifyInvitesBanner key={community.idHex} community={community} folded={folded} />}
            <button
              type="button"
              onClick={() => {
                selectPane("all");
                onNavigate?.();
              }}
              className={cn(
                "flex w-full items-center gap-2 px-2 py-1.5 touch:py-3 text-sm transition-colors text-left clip-corner-lg",
                view === "all"
                  ? "bg-primary text-primary-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground hover:bg-foreground/5",
              )}
              aria-current={view === "all"}
            >
              <Rss className="size-4 shrink-0" />
              <span className="truncate flex-1 min-w-0"><FormattedMessage id="concordPage.pane.allMessages" defaultMessage="All messages" /></span>
            </button>
            <button
              type="button"
              onClick={() => {
                selectPane("mentions");
                onNavigate?.();
              }}
              className={cn(
                "flex w-full items-center gap-2 px-2 py-1.5 touch:py-3 text-sm transition-colors text-left clip-corner-lg",
                view === "mentions"
                  ? "bg-primary text-primary-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground hover:bg-foreground/5",
                view !== "mentions" && hasUnreadMention && "text-foreground font-semibold",
              )}
              aria-current={view === "mentions"}
            >
              <AtSign className="size-4 shrink-0" />
              <span className="truncate flex-1 min-w-0"><FormattedMessage id="concordPage.pane.mentions" defaultMessage="Mentions" /></span>
              {view !== "mentions" && hasUnreadMention ? (
                <span
                  className="shrink-0 flex items-center justify-center min-w-4 h-4 px-1 rounded-full bg-primary text-primary-foreground text-3xs font-bold leading-none"
                  aria-label={intl.formatMessage({ id: "concordPage.unreadMentions", defaultMessage: "You have unread mentions" })}
                >
                  @
                </span>
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => {
                selectPane("threads");
                onNavigate?.();
              }}
              className={cn(
                "flex w-full items-center gap-2 px-2 py-1.5 touch:py-3 text-sm transition-colors text-left clip-corner-lg",
                view === "threads"
                  ? "bg-primary text-primary-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground hover:bg-foreground/5",
                view !== "threads" && hasNewThreadReplies && "text-foreground font-semibold",
              )}
              aria-current={view === "threads"}
            >
              <MessagesSquare className="size-4 shrink-0" />
              <span className="truncate flex-1 min-w-0"><FormattedMessage id="concordPage.pane.threads" defaultMessage="Threads" /></span>
              {view !== "threads" && hasNewThreadReplies ? (
                <span
                  className="shrink-0 size-2 rounded-full bg-primary"
                  aria-label={intl.formatMessage({ id: "concordPage.newThreadReplies", defaultMessage: "New thread replies" })}
                />
              ) : null}
            </button>
            {hasProjects && (
              <button
                type="button"
                onClick={() => {
                  setProjectsTouched(true);
                  selectPane("projects");
                  onNavigate?.();
                }}
                className={cn(
                  "flex w-full items-center gap-2 px-2 py-1.5 touch:py-3 text-sm transition-colors text-left clip-corner-lg",
                  view === "projects"
                    ? "bg-primary text-primary-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground hover:bg-foreground/5",
                )}
                aria-current={view === "projects"}
              >
                <FolderGit2 className="size-4 shrink-0" />
                <span className="truncate flex-1 min-w-0"><FormattedMessage id="concordPage.pane.projects" defaultMessage="Projects" /></span>
              </button>
            )}
          </>
        ) : undefined
      }
    >
      {!community || channels.length === 0 ? (
        showChannelSkeleton ? (
          <div className="space-y-2 px-2 py-1">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-7 w-full" />
            ))}
          </div>
        ) : null
      ) : (
        <>
          {uncategorizedChannels.filter((c) => !mutedChannelIds.has(c.idHex)).map((c) => renderChannelRow(c))}
          {channelCategories.map((group) => {
            const unmuted = group.channels.filter((c) => !mutedChannelIds.has(c.idHex));
            if (unmuted.length === 0 && group.channels.length > 0) return null;
            const collapsed = collapsedCategories.has(group.key);
            // A collapsed category still shows the active channel and anything unread.
            const shown = collapsed
              ? unmuted.filter(
                  (c) =>
                    (view === "channel" && channel?.idHex === c.idHex) || unreadByChannel[c.idHex],
                )
              : unmuted;
            return (
              // `space-y-0.5` mirrors the sidebar's row spacing for nested rows.
              <div key={group.key} className="space-y-0.5">
                <ChannelCategoryHeading
                  name={group.name}
                  collapsed={collapsed}
                  onToggle={() => toggleCategory(group.key)}
                  hasUnread={unmuted.some((c) => unreadByChannel[c.idHex])}
                  highlight={
                    channelDrag.dragging &&
                    !channelDrag.target?.newCategory &&
                    channelDrag.target?.category === (rankedNames ? group.key : group.name)
                  }
                  onRename={
                    canManageChannels
                      ? () => setCategoryPrompt({ channels: group.channels, initial: group.name, ...(rankedControls.ranked ? { categoryId: group.key } : {}) })
                      : undefined
                  }
                  onUngroup={
                    canManageChannels ? () => void refileCategory(group.channels, undefined) : undefined
                  }
                  {...rankedControls.actionsFor(group.key, group.name)}
                />
                {shown.map((c) => renderChannelRow(c))}
                {group.channels.length === 0 && canManageChannels && channelDrag.dragging && (
                  <div data-ch-slot data-ch-empty data-ch-index={emptyIndexOf.get(group.key) ?? 0} data-ch-category={group.key} className="h-6" />
                )}
              </div>
            );
          })}
          {mutedChannelIds.size > 0 && (() => {
            const muted = renderedChannels.filter((c) => mutedChannelIds.has(c.idHex));
            const collapsed = !collapsedCategories.has(MUTED_GROUP_OPEN);
            // Collapsed still shows the active channel (a muted one never counts as unread).
            const shown = collapsed
              ? muted.filter((c) => view === "channel" && channel?.idHex === c.idHex)
              : muted;
            return (
              <div className="space-y-0.5">
                <ChannelCategoryHeading
                  name={intl.formatMessage(
                    { id: "concordPage.mutedChannels", defaultMessage: "Muted · {count}" },
                    { count: muted.length },
                  )}
                  collapsed={collapsed}
                  onToggle={() => toggleCategory(MUTED_GROUP_OPEN)}
                />
                {shown.map((c) => renderChannelRow(c, false))}
              </div>
            );
          })()}
          {/* Trailing drop zone (drag only): names a new category for the channel. */}
          {channelDrag.dragging && (
            <div
              data-ch-newzone
              className={cn(
                "mt-2 flex items-center justify-center gap-1.5 clip-hairline-lg px-2 py-3 text-2xs font-semibold uppercase tracking-wider transition-colors",
                channelDrag.target?.newCategory
                  ? "[--edge:var(--primary)] [--fill:var(--primary)/0.05] [--fill-hover:var(--primary)/0.05] text-primary"
                  : "[--edge:var(--primary)/0.5] [--fill:var(--background)/0.4] [--fill-hover:var(--background)/0.4] text-muted-foreground/70",
              )}
            >
              <Plus className="size-3.5" />
              <FormattedMessage id="concordPage.newCategory" defaultMessage="New category" />
            </div>
          )}
        </>
      )}

      {/* Drag chrome in channel shape, as in ServerRail.tsx. */}

      {channelDrag.pointer && draggedChannel && (
        <div
          className="pointer-events-none fixed z-[300] -translate-y-1/2 animate-in zoom-in-75 duration-150"
          style={{ left: (channelDrag.columnX?.left ?? 0) + 12, top: channelDrag.pointer.y }}
        >
          <span className="flex max-w-48 items-center gap-2 rotate-[-2deg] scale-105 clip-corner-lg bg-muted px-3 py-1.5 text-sm font-medium ring-2 ring-primary [filter:drop-shadow(0_8px_16px_rgba(0,0,0,0.55))_drop-shadow(0_0_8px_hsl(var(--primary)/0.6))]">
            <ChannelGlyph isPrivate={draggedChannel.isPrivate} view={draggedChannel.view} className="size-4 shrink-0" />
            <span className="truncate">{draggedChannel.name}</span>
          </span>
        </div>
      )}

      {/* Grabbing-cursor layer: Chromium only re-evaluates the cursor during a drag
          when a new element appears. Must not be pointer-events-none. */}
      {channelDrag.dragging && (
        <div className="fixed inset-0 z-[298] cursor-grabbing" aria-hidden />
      )}

      {channelDrag.indicatorY !== null && !channelDrag.target?.newCategory && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[299] h-0.5 rounded-full bg-primary shadow-[0_0_6px_hsl(var(--primary)/0.7)]"
          style={{
            top: channelDrag.indicatorY - 1,
            left: (channelDrag.columnX?.left ?? 0) + 6,
            width: (channelDrag.columnX?.width ?? 0) - 12,
          }}
        />
      )}
    </ChannelSidebarView>
  );

  return (
    <ChannelNavContext.Provider value={channelNav}>
      {/* Member kind-0s often live only on the community's own relays. */}
      <ProfileRelayHints relays={community?.relays} />
      {/* Always mounted, so the hosts beside it keep their places; a preview runs no duties. */}
      <CommunityWatchers baseCommunity={memberCommunity} community={previewing ? undefined : community} onSelfRemoved={onSelfRemoved} />
      {unreadHost}
      {mentionsHost}
      {threadsHost}
      <MemberRolesContext.Provider value={memberRolesValue}>
      <CommunityNicknamesContext.Provider value={nicknames}>
      <CommunityPicturesContext.Provider value={pictures}>
      <MemberActionsContext.Provider value={memberActionsValue}>
      <MentionRosterContext.Provider value={memberPubkeys}>
      <ConcordMediaHold community={community} trusted={trustedAuthors}>
      <ChatShell
        scope={appScope}
        reveal={{
          open: channelsOpen,
          onReveal: () => setChannelsOpen(true),
          onClose: () => {
            if (!channel && closeTarget) selectChannel(closeTarget.idHex);
            setChannelsOpen(false);
          },
          // A pane (All messages, Mentions, …) is content of its own.
          canClose: !!closeTarget || !!routePane,
          underlay: (
            <>
              {/* No onNavigate: closing this list would flash this community's chat
                  before the route changes. */}
              <ServerRail />
              {channelList(() => setChannelsOpen(false), "touch:max-sidebar:flex-1")}
            </>
          ),
        }}
      >
        {channelClosed ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-muted-foreground">
            <div className="flex max-w-sm flex-col items-center gap-3">
              <MessagesSquare className="size-12 opacity-30" />
              <p className="text-sm">
                <FormattedMessage id="concordPage.noChannelOpen" defaultMessage="Select a channel to start chatting" />
              </p>
            </div>
          </div>
        ) : (<>
          {/* A docked Manage community page is a form: its bar shares the page's column. */}
          <ChatHeader className={managedPane && autoSelectChannel ? FORM_BAR : undefined}>
            {/* Phones: a Manage community section goes back to its list of sections. */}
            {managedPane && !autoSelectChannel ? (
              <ChatHeaderBack onClick={() => selectPane("manage")} label={MANAGE_HEADER.label} />
            ) : (
              <ChatHeaderBack onClick={() => setChannelsOpen(true)} />
            )}
            <ChatHeaderTitle
              glyph={(className) =>
                paneHeader ? (
                  <paneHeader.icon className={className} />
                ) : (
                  <ChannelGlyph isPrivate={channel?.isPrivate} view={channel?.view} className={className} />
                )
              }
              // Desktop lists the sections in the sidebar, so the bar names the open one.
              // A Manage community section names itself (its list, or the sidebar, names the whole).
              title={managedPane ? MODERATION_TABS[managedPane].label : paneHeader ? paneHeader.label : channel?.name ?? "…"}
              topic={managedPane === "members" && autoSelectChannel
                ? intl.formatMessage({ id: "concordPage.manage.memberCount", defaultMessage: "{count, plural, one {# member} other {# members}}" }, { count: memberPubkeys.length })
                : paneHeader ? undefined : channel?.topic}
              form={!!managedPane}
              avatar={<TitleAvatar icon={folded?.metadata?.icon} name={community?.name} />}
              context={community?.name ?? "…"}
              onContextClick={community && !previewing ? () => selectPane("settings") : undefined}
              contextLabel={intl.formatMessage({ id: "concordPage.pane.communitySettings", defaultMessage: "Community settings" })}
              indicator={(className) => <SyncStatusIndicator priorityScope={channelScope} className={className} />}
            />
            <ChatHeaderActions>
              {/* A forum has no call, pins bar or events. */}
              {user && view === "channel" && channel && channel.view !== "forum" && (!folded?.rankedRoster || channel.view === "voice" || inThisVoice) && !dissolved && (
                <ChatHeaderAction
                  icon={inThisVoice ? Headphones : Phone}
                  label={inThisVoice ? intl.formatMessage({ id: "concordPage.header.inVoice", defaultMessage: "In voice" }) : intl.formatMessage({ id: "concordPage.header.joinVoice", defaultMessage: "Join voice" })}
                  className={cn(inThisVoice && "text-success")}
                  disabled={inThisVoice}
                  onClick={() => channel && handleJoinVoice(channel, activeBroker ?? null)}
                />
              )}
              {view === "channel" && channel && (
                <ChatHeaderAction
                  icon={Search}
                  label={intl.formatMessage({ id: "concordPage.header.searchMessages", defaultMessage: "Search messages" })}
                  pressed={searchOpen}
                  className="hidden sidebar:inline-flex"
                  onClick={() => setSearchOpen(true)}
                />
              )}
              {view === "channel" && channel && channel.view !== "forum" && (pins.pins.length > 0 || pins.dark) && (
                <ChatHeaderAction
                  icon={Pin}
                  label={
                    pinsOpen
                      ? intl.formatMessage({ id: "concordPage.header.hidePins", defaultMessage: "Hide pinned messages" })
                      : intl.formatMessage({ id: "concordPage.header.showPins", defaultMessage: "Show pinned messages" })
                  }
                  tooltip={intl.formatMessage({ id: "concordPage.header.pins", defaultMessage: "Pinned messages" })}
                  pressed={pinsOpen}
                  onClick={() => setPinsOpen((v) => !v)}
                />
              )}

              {/* Like pins, only once there is something to show; staff schedule from ⋮. */}
              {view === "channel" && channel && channel.view !== "forum" && calendar.events.length > 0 && (
                <ChatHeaderAction
                  icon={CalendarClock}
                  label={eventsOpen ? intl.formatMessage({ id: "concordPage.header.hideEvents", defaultMessage: "Hide events" }) : intl.formatMessage({ id: "concordPage.header.showEvents", defaultMessage: "Show events" })}
                  tooltip={intl.formatMessage({ id: "concordPage.header.events", defaultMessage: "Events" })}
                  pressed={eventsOpen}
                  onClick={() => setEventsOpen((v) => !v)}
                />
              )}

              <DropdownMenu touchSheet>
                <ChatHeaderMenuTrigger />
                <DropdownMenuContent align="end" className="min-w-52" onCloseAutoFocus={keepItemFocus}>
                  <ChatHeaderViewItems
                    onSearch={view === "channel" && channel ? () => setSearchOpen(true) : undefined}
                    onMembers={() => setMembersOpen(true)}
                    membersVisible={membersVisible}
                    onToggleMembers={managedPane ? undefined : toggleMembersVisible}
                  />
                  {view === "channel" && channel && channel.view !== "forum" && calendar.canModerate && calendar.events.length === 0 && (
                    <DropdownMenuItem onClick={() => setCreateEventOpen(true)}>
                      <CalendarClock className="size-4" />
                      <FormattedMessage id="concordPage.menu.scheduleEvent" defaultMessage="Schedule an event" />
                    </DropdownMenuItem>
                  )}
                  {view === "channel" && channel?.isPrivate && addableChannelRoles.length > 0 && (
                    <DropdownMenuItem onClick={openAddMembers}>
                      <UserPlus className="size-4" />
                      <FormattedMessage id="concordPage.menu.addMembers" defaultMessage="Add members" />
                    </DropdownMenuItem>
                  )}
                  {user && !dissolved && (
                    <DropdownMenuItem onClick={() => setInviteOpen(true)}>
                      <UserPlus className="size-4" />
                      <FormattedMessage id="concordPage.communityMenu.invitePeople" defaultMessage="Invite people" />
                    </DropdownMenuItem>
                  )}
                  {/* A forum's alternate view (CORD-03 §2): the plain timeline. */}
                  {view === "channel" && channel?.view === "forum" && (
                    <DropdownMenuItem onClick={toggleForumPresentation}>
                      {forumOpensAsChat ? <MessageSquareText className="size-4" /> : <Hash className="size-4" />}
                      {forumOpensAsChat
                        ? intl.formatMessage({ id: "concordPage.menu.viewAsPosts", defaultMessage: "View as posts" })
                        : intl.formatMessage({ id: "concordPage.menu.viewAsChat", defaultMessage: "View as chat" })}
                    </DropdownMenuItem>
                  )}
                  {user && channelMuteKey && (
                    <MuteDropdownItem
                      until={channelMutedUntil}
                      muteLabel={intl.formatMessage({ id: "concordPage.menu.muteChannel", defaultMessage: "Mute channel" })}
                      unmuteLabel={intl.formatMessage({ id: "concordPage.menu.unmuteChannel", defaultMessage: "Unmute channel" })}
                      onMute={(until) => mute(channelMuteKey, until)}
                      onUnmute={() => unmute(channelMuteKey)}
                    />
                  )}
                  {canManageChannels && community && !dissolved && (
                    communityPause ? (
                      <DropdownMenuItem onClick={() => clearPause.mutate()}>
                        <Play className="size-4" />
                        <FormattedMessage id="concordPage.menu.resume" defaultMessage="Resume community" />
                      </DropdownMenuItem>
                    ) : (
                      // A duration submenu, not a toggle: pausing freezes chat for
                      // everyone, and a bounded pause lifts on its own (CORD-04 §8).
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                          <Pause className="size-4" />
                          <FormattedMessage id="concordPage.menu.pause" defaultMessage="Pause community" />
                        </DropdownMenuSubTrigger>
                        <DropdownMenuPortal>
                          <DropdownMenuSubContent>
                            {PAUSE_DURATIONS.map((d) => (
                              <DropdownMenuItem
                                key={d.secs ?? "open"}
                               
                                onClick={() =>
                                  setPaused.mutate(
                                    d.secs === undefined
                                      ? {}
                                      : { untilSecs: nowSecs() + d.secs },
                                  )
                                }
                              >
                                {d.label}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuSubContent>
                        </DropdownMenuPortal>
                      </DropdownMenuSub>
                    )
                  )}
                  {autoSelectChannel && view === "channel" && channel && (
                    <DropdownMenuItem className="hidden sidebar:flex" onClick={closeChannel}>
                      <X className="size-4" />
                      <FormattedMessage id="concordPage.header.closeChannel" defaultMessage="Close channel" />
                      <DropdownMenuShortcut>
                        <FormattedMessage id="concordPage.header.closeChannelKey" defaultMessage="Esc" />
                      </DropdownMenuShortcut>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </ChatHeaderActions>

            {view === "channel" && channel && (
              <ChatSearchBar
                open={searchOpen}
                value={searchFilters.query}
                onChange={(query) => setSearchFilters((f) => resolveTypedTokens({ ...f, query }))}
                onClose={closeSearch}
                placeholder={intl.formatMessage({ id: "concordPage.search.placeholder", defaultMessage: "Search all channels…" })}
                suggestions={(input) => (
                  <SearchTokenSuggest
                    inputRef={input}
                    filters={searchFilters}
                    onChange={setSearchFilters}
                    members={memberPubkeys}
                    channels={channels}
                  />
                )}
                filters={
                  <SearchFiltersPopover
                    channels={channels}
                    members={memberPubkeys}
                    filters={searchFilters}
                    onChange={setSearchFilters}
                  />
                }
              />
            )}
          </ChatHeader>

          <CallStageSlot active={inThisVoice && view === "channel"} />

          {appScope && <AppStageSlot scope={appScope} />}

          <div className="relative flex flex-1 min-h-0">
            <ComposerBoundsProvider value={composerBoundsRef}>
            <div className={cn(
              "flex-1 min-w-0 flex flex-col",
              chatColumnClass,
              openTicket && ticketExpanded && "thread:flex-none thread:w-0 thread:opacity-0 thread:overflow-hidden thread:pointer-events-none",
            )}>
              {previewing && <PreviewBanner />}
              {view === "all" ? (
                <div onScroll={onFeedScroll} className="flex-1 min-h-0 overflow-y-auto overflow-x-clip overscroll-contain scrollbar-stable pb-safe">
                  <AllMessagesView
                    channels={channels}
                    messages={feed.messages}
                    isLoading={feed.isLoading}
                    hasMore={feed.hasMore}
                    isLoadingOlder={feed.isLoadingOlder}
                    onLoadOlder={feed.loadOlder}
                    onJump={jumpToMention}
                    mentionsEveryone={messageMentionsEveryone}
                    onMarkAllRead={Object.keys(unreadByChannel).length > 0 ? markFeedRead : undefined}
                  />
                </div>
              ) : view === "mentions" ? (
                <div className="flex-1 min-h-0 overflow-y-auto overflow-x-clip overscroll-contain scrollbar-stable pb-safe">
                  <MentionsView
                    channels={channels}
                    mentions={mentions}
                    isLoading={mentionsLoading}
                    onJump={jumpToMention}
                    mentionsEveryone={messageMentionsEveryone}
                  />
                </div>
              ) : view === "manage" ? (
                // Phones: Manage community is a list of its sections, each opening as a page.
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-gutter pt-3 pb-safe">
                  <ModerationNav access={moderationAccess} onSelect={selectPane} />
                </div>
              ) : managedPane ? (
                <div className={cn("flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain pb-safe", autoSelectChannel ? FORM_SCROLLER : "scrollbar-stable")}>
                  {community && (
                    <ModerationView
                      community={community}
                      pane={managedPane}
                      docked={autoSelectChannel}
                      access={moderationAccess}
                      memberPubkeys={memberPubkeys}
                      canModerateMembers={canKickAny || canBanAny}
                      canManageRoles={canManageRoles && !dissolved}
                      canBan={canBanAny}
                      onSelect={selectPane}
                      overview={
                        managedPane === "overview" && (
                          <OverviewView
                            community={community}
                            channels={channels}
                            folded={folded}
                            memberCount={memberPubkeys.length}
                            access={moderationAccess}
                            onSelect={selectPane}
                            canKick={moderation.canKick}
                            canBan={moderation.canBan}
                            onKick={setKickTarget}
                            onBan={setBanTarget}
                          />
                        )
                      }
                      settings={
                        managedPane === "settings" && (
                          <Suspense fallback={paneLoading}>
                            <CommunitySettingsView
                              community={community}
                              metadata={folded?.metadata}
                              ownerHex={ownerHex}
                              memberCount={memberPubkeys.length}
                              canManageMetadata={canManageMetadata}
                              canManageChannels={canManageChannels}
                              editorOps={editorOps}
                              onNewChannel={canManageChannels ? () => setCreatingChannel(true) : undefined}
                              onOpenInvites={() => selectPane("invites")}
                              onOpenMembers={autoSelectChannel ? undefined : () => setMembersOpen(true)}
                              tab={settingsTab}
                              onTabChange={setSettingsTab}
                              // Desktop lists the sections in the sidebar (ModerationNav).
                              tabStrip={!autoSelectChannel}
                            />
                          </Suspense>
                        )
                      }
                      safety={
                        managedPane === "safety" && (
                          <>
                            <ApprovalGateSection
                              community={community}
                              folded={folded}
                              channels={channels}
                              members={memberPubkeys}
                              observed={observed}
                            />
                            <SuspiciousActivityView
                              community={community}
                              channels={channels}
                              folded={folded}
                              ban={moderation.ban}
                              kick={(target) => moderation.kick({ target })}
                              canBan={moderation.canBan}
                              canKick={moderation.canKick}
                            />
                          </>
                        )
                      }
                    />
                  )}
                </div>
              ) : view === "threads" ? (
                <div className="flex-1 min-h-0 overflow-y-auto overflow-x-clip overscroll-contain scrollbar-stable pb-safe">
                  <ThreadsView
                    channels={channels}
                    threads={displayedThreads}
                    isLoading={threadsLoading}
                    onOpen={openThreadFromList}
                    mentionsEveryone={messageMentionsEveryone}
                  />
                </div>
              ) : view === "projects" ? (
                <div className="flex-1 min-h-0 overflow-y-auto overflow-x-clip overscroll-contain scrollbar-stable pb-safe">
                  <Suspense fallback={paneLoading}>
                  <ProjectsView
                    repos={projects.repos}
                    items={projects.items}
                    isLoading={projects.isLoading}
                    intro={intl.formatMessage({ id: "concordPage.projects.intro", defaultMessage: "Browse this community's repositories and activity." })}
                    emptyHint={intl.formatMessage({ id: "concordPage.projects.emptyHint", defaultMessage: "Repositories attached to this community's channels will appear here." })}
                    onOpenItem={openProjectItem}
                    headerExtra={
                      <div className="flex items-center gap-1.5">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-8 text-muted-foreground"
                              aria-label={intl.formatMessage({ id: "concordPage.projects.refresh", defaultMessage: "Refresh repository activity" })}
                              disabled={projects.isSyncing}
                              onClick={projects.refresh}
                            >
                              <RefreshCw className={cn("size-4", projects.isSyncing && "animate-spin")} />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent><FormattedMessage id="concordPage.projects.refresh" defaultMessage="Refresh repository activity" /></TooltipContent>
                        </Tooltip>
                        {user && <NewIssueDialog repos={projects.repos} items={projects.items} onCreate={handleCreateIssue} />}
                      </div>
                    }
                  />
                  </Suspense>
                </div>
              ) : searching ? (
                <div className="flex-1 min-h-0 overflow-y-auto overflow-x-clip overscroll-contain scrollbar-stable pb-safe">
                  <SearchResultsView
                    channels={channels}
                    results={searchResults}
                    isLoading={searchLoading}
                    query={searchText(searchFilters.query)}
                    onJump={jumpFromSearch}
                    filters={searchFilters}
                    onFiltersChange={setSearchFilters}
                    historyIncomplete={searchHistoryIncomplete}
                    hasMore={searchHasMore}
                    loadingMore={searchLoadingMore}
                    onLoadMore={loadMoreSearch}
                  />
                </div>
              ) : (
                <>
                  {/* Pins/events bars are chat furniture; forums don't mount them. */}
                  {presentation !== "feed" && (
                  <PinnedBar
                    open={pinsOpen}
                    pins={pins.pins}
                    dark={pins.dark}
                    canUnpin={pins.canPin}
                    isUnpinning={pins.isUnpinning}
                    staleEdits={pins.staleEdits}
                    isRefreshingEdits={pins.isRefreshingEdits}
                    onRefreshEdits={pins.canPin ? () => {
                      void (async () => {
                        try {
                          const n = await pins.refreshEdits();
                          toast({
                            title:
                              n > 0
                                ? t(
                                    {
                                      id: "concordPage.pin.refreshed",
                                      defaultMessage: "{count, plural, one {Updated # pin} other {Updated # pins}}",
                                    },
                                    { count: n },
                                  )
                                : t({ id: "concordPage.pin.current", defaultMessage: "Pins already current" }),
                          });
                        } catch (e) {
                          toast({ title: t({ id: "concordPage.pin.updateFailed", defaultMessage: "Couldn't update pins" }), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
                        }
                      })();
                    } : undefined}
                    onJump={jumpWithinChannel}
                    onUnpin={(rumorId) => {
                      void (async () => {
                        try {
                          await pins.unpin({ rumorId });
                        } catch (e) {
                          toast({ title: t({ id: "concordPage.pin.unpinFailed", defaultMessage: "Couldn't unpin" }), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
                        }
                      })();
                    }}
                    onClose={() => setPinsOpen(false)}
                  />
                  )}
                  {presentation !== "feed" && (
                  <CalendarEventsBar
                    open={eventsOpen}
                    calendar={calendar}
                    onClose={() => setEventsOpen(false)}
                    onCreate={() => setCreateEventOpen(true)}
                    onDelete={(event) => { void calendar.remove(event); }}
                  />
                  )}
                  {presentation === "feed" && editingPost && (
                    <PostEditDialog
                      key={editingPost.id}
                      title={subjectOf(editingPost) ?? ""}
                      tags={posts.get(editingPost.id)?.tags ?? []}
                      poll={isPollPost(editingPost)}
                      forum={forum}
                      manages={managesPosts}
                      onSave={(change) => changePost(editingPost, change)}
                      onClose={() => setEditingPost(null)}
                    />
                  )}
                  {presentation === "feed" && channel && newPostOpen ? (
                    // Writing a post takes the feed's place: a page, not a bar.
                    <NewPostPane
                      className="flex-1 min-h-0"
                      channelName={channel.name}
                      groupId={channel.idHex}
                      mentionPubkeys={memberPubkeys}
                      canMentionEveryone={transport.canMentionEveryone}
                      mentionRoles={transport.mentionRoles}
                      conversationRelays={community?.relays}
                      canSend={composerCanSend}
                      disappearingTimer={resolveMessageTimer}
                      forumTags={postableTags}
                      requireTag={forum.requireTag}
                      onSubmit={handleCreatePost}
                      onCancel={() => setNewPostOpen(false)}
                    />
                  ) : presentation === "feed" && channel && threadRoot ? (
                    // Reading a post takes the feed's place (route `/t/<root>`, so back
                    // returns to the feed).
                    <ForumPostPage
                      className="flex-1 min-h-0"
                      root={threadRoot}
                      title={subjectOf(threadRoot) ?? ""}
                      view={posts.get(threadRoot.id)}
                      pinned={pins.isPinned(threadRoot.id)}
                      transport={transport}
                      groupId={channel.idHex}
                      canWrite={canWrite}
                      postNotice={commentNotice}
                      mentionPubkeys={memberPubkeys}
                      conversationRelays={community?.relays}
                      disappearingTimer={resolveMessageTimer}
                      autoFocus={threadAutoFocus}
                      onLock={canWrite && managesPosts ? lockPost : undefined}
                      onEdit={mayEditPost(threadRoot) ? setEditingPost : undefined}
                      onBack={closeThread}
                    />
                  ) : presentation === "feed" ? (
                    <ForumFeed
                      key={channel?.idHex}
                      className="flex-1 min-h-0"
                      posts={feedPosts}
                      sort={forumSort}
                      onSortChange={setForumSort}
                      layout={forumLayout}
                      onLayoutChange={setForumLayout}
                      onLock={canWrite && managesPosts ? lockPost : undefined}
                      onEdit={setEditingPost}
                      canEdit={mayEditPost}
                      isLoading={Boolean(baseTransport.isLoading)}
                      syncing={channelSyncing || gateResolving}
                      hasMore={transport.hasMore}
                      isLoadingOlder={transport.isLoadingOlder}
                      onLoadOlder={transport.loadOlder}
                      onOpen={openPost}
                      isNew={isPostNew}
                      onNewPost={canWrite && canPost ? () => setNewPostOpen(true) : undefined}
                      viewer={user?.pubkey}
                      canModerate={transport.canModerate}
                      onDelete={transport.deleteMessage}
                      banner={
                        <>
                          {communityPause && channel && (
                            <CommunityPauseBanner
                              pause={communityPause}
                              canManage={canManageChannels}
                              onResume={() => clearPause.mutate()}
                              resuming={clearPause.isPending}
                            />
                          )}
                          <PendingJoinNotice state={pendingJoin.state} onRetry={pendingJoin.retry} />
                        </>
                      }
                    />
                  ) : (
                  <KeptTimelines active={channel?.idHex} timelines={keptTimelines}>{liveTimeline}</KeptTimelines>
                  )}

                  {presentation !== "feed" && typingPubkeys.length > 0 && <TypingIndicator pubkeys={typingPubkeys} />}
                  {previewing && communityId ? (
                    <PreviewJoinBar communityId={communityId} />
                  ) : dissolved ? (
                    <div className="mx-gutter mb-[max(0.75rem,var(--bottom-chrome-pad))] sidebar:mb-3 mt-1 px-3 py-3 clip-corner-lg bg-destructive/10 flex items-center gap-3">
                      <Trash2 className="size-5 shrink-0 text-destructive" />
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="font-medium text-destructive">
                          <FormattedMessage id="concordPage.dissolved.title" defaultMessage="This community was dissolved by its owner." />
                        </p>
                        <p className="text-muted-foreground">
                          <FormattedMessage id="concordPage.dissolved.description" defaultMessage="It's now read-only. You can still browse the history, or remove it from your list." />
                        </p>
                      </div>
                      <Button
                        variant="destructive"
                        size="sm"
                        className="shrink-0 clip-corner-lg"
                        disabled={isLeaving}
                        onClick={handleLeave}
                      >
                        {isLeaving ? <Loader2 className="size-4 animate-spin" /> : <FormattedMessage {...common.remove} />}
                      </Button>
                    </div>
                  ) : excluded ? (
                    <div className="mx-gutter mb-[max(0.75rem,var(--bottom-chrome-pad))] sidebar:mb-3 mt-1 px-3 py-3 clip-corner-lg bg-muted/60 flex items-center gap-3">
                      <Lock className="size-5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="font-medium">
                          <FormattedMessage id="concordPage.excluded.title" defaultMessage="You no longer have access to this community." />
                        </p>
                        <p className="text-muted-foreground">
                          <FormattedMessage id="concordPage.excluded.description" defaultMessage="A moderator rotated its keys without you. Your history stays readable; new messages won't. It reappears if you're re-invited, or you can leave." />
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="shrink-0 clip-corner-lg"
                        disabled={isLeaving}
                        onClick={handleLeave}
                      >
                        {isLeaving ? <Loader2 className="size-4 animate-spin" /> : <FormattedMessage id="concordPage.excluded.leave" defaultMessage="Leave" />}
                      </Button>
                    </div>
                  ) : user && channel && timedOut && presentation !== "feed" ? (
                    <div className="mx-gutter mb-[max(0.75rem,var(--bottom-chrome-pad))] sidebar:mb-3 mt-1 px-3 py-3 clip-corner-lg bg-muted/60 flex items-center gap-3">
                      <Lock className="size-5 shrink-0 text-muted-foreground" />
                      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                        <FormattedMessage
                          id="concordPage.timedOut.banner"
                          defaultMessage="You're timed out until {until}. You can read, but not post."
                          values={{ until: intl.formatDate((guestbookTimeouts.get(user.pubkey)?.until ?? 0) * 1000, { dateStyle: "medium", timeStyle: "short" }) }}
                        />
                      </p>
                    </div>
                  ) : user && channel && !canPost && presentation !== "feed" ? (
                    // Locked, not refused on send (Vector `channelAllowsSend`, `channelAwaitsWriterKey`).
                    <div className="mx-gutter mb-[max(0.75rem,var(--bottom-chrome-pad))] sidebar:mb-3 mt-1 px-3 py-3 clip-corner-lg bg-muted/60 flex items-center gap-3">
                      <Lock className="size-5 shrink-0 text-muted-foreground" />
                      <p className="min-w-0 flex-1 text-sm text-muted-foreground">{postNotice}</p>
                      {!sendDenied && writerKey.undecrypted && (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="shrink-0 clip-corner-lg"
                          disabled={writerKey.retrying}
                          onClick={retryWriterKeyClick}
                        >
                          {writerKey.retrying ? <Loader2 className="size-4 animate-spin" /> : <FormattedMessage {...common.tryAgain} />}
                        </Button>
                      )}
                    </div>
                  ) : stranded ? (
                    <div className="mx-gutter mb-[max(0.75rem,var(--bottom-chrome-pad))] sidebar:mb-3 mt-1 px-3 py-3 clip-corner-lg bg-muted/60 flex items-center gap-3">
                      <Lock className="size-5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="font-medium">
                          <FormattedMessage id="concordPage.stranded.title" defaultMessage="This invite link is out of date." />
                        </p>
                        <p className="text-muted-foreground">
                          {canRecover
                            ? intl.formatMessage({ id: "concordPage.stranded.descriptionRecover", defaultMessage: "The community rotated its keys after this link was made, so you're on an older version and can't read new messages. This checks for updated keys automatically; you can also ask whoever invited you for a fresh invite, or ask a moderator to send you the current keys." })
                            : intl.formatMessage({ id: "concordPage.stranded.description", defaultMessage: "The community rotated its keys after this link was made, so you're on an older version and can't read new messages. Ask whoever invited you for a fresh invite, or ask a moderator to send you the current keys." })}
                        </p>
                      </div>
                      {canRecover && (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="shrink-0 clip-corner-lg"
                          disabled={recoveryChecking}
                          onClick={() => void recoveryCheckNow()}
                        >
                          {recoveryChecking ? <Loader2 className="size-4 animate-spin" /> : <FormattedMessage id="concordPage.stranded.checkAgain" defaultMessage="Check again" />}
                        </Button>
                      )}
                    </div>
                  ) : (
                    channel && presentation !== "feed" && (
                      <>
                        {communityPause && (
                          <CommunityPauseBanner
                            pause={communityPause}
                            canManage={canManageChannels}
                            onResume={() => clearPause.mutate()}
                            resuming={clearPause.isPending}
                          />
                        )}
                        <PendingJoinNotice state={pendingJoin.state} onRetry={pendingJoin.retry} />
                        <ChatComposer
                          relayUrl="dm"
                          groupId={channel.idHex}
                          messages={NO_COMPOSER_MESSAGES}
                          // The canonical share address, not the current location.
                          shareRoute={channelRoute && chatRoute(channelRoute)}
                          mentionPubkeys={memberPubkeys}
                          canMentionEveryone={transport.canMentionEveryone}
                      mentionRoles={transport.mentionRoles}
                          botCommands
                          recentAuthors={recentAuthors}
                          conversationRelays={community?.relays}
                          placeholder={
                            communityPaused
                              ? intl.formatMessage({ id: "concordPage.composer.paused", defaultMessage: "This community is paused" })
                              : user
                                ? channel.isPrivate && restrictedChannel
                                  ? intl.formatMessage(
                                      { id: "concordPage.composer.placeholderPrivateRestricted", defaultMessage: "Message #{channel} · Private, only some members can post" },
                                      { channel: channel.name },
                                    )
                                  : channel.isPrivate
                                    ? intl.formatMessage(
                                        { id: "concordPage.composer.placeholderPrivate", defaultMessage: "Message #{channel} · Private" },
                                        { channel: channel.name },
                                      )
                                    : restrictedChannel
                                      ? intl.formatMessage(
                                          { id: "concordPage.composer.placeholderRestricted", defaultMessage: "Message #{channel} · Only some members can post" },
                                          { channel: channel.name },
                                        )
                                      : intl.formatMessage(
                                          { id: "concordPage.composer.placeholder", defaultMessage: "Message #{channel}" },
                                          { channel: channel.name },
                                        )
                                : intl.formatMessage({ id: "concordPage.composer.signIn", defaultMessage: "Sign in to send" })
                          }
                          // Android Direct Share: channel first so truncation keeps it; the
                          // community after tells same-named channels apart. No icon URL: the
                          // community image is encrypted, so useShareShortcuts hands over the
                          // rail's thumbnail.
                          shareLabel={community?.name ? `#${channel.name} · ${community.name}` : `#${channel.name}`}
                          shareSpaceName={community?.name}
                          sendOverride={sendFromComposer}
                          canSend={composerCanSend}
                          onPollSubmit={transport.sendPoll}
                          replyTo={replyTo}
                          sealed
                          textEffects
                          onCancelReply={cancelReply}
                          onJumpToReply={jumpWithinChannel}
                          onTyping={publishTyping}
                          encryptAttachments
                          disappearingTimer={resolveMessageTimer}
                          onEditLast={canWrite ? editLast : undefined}
                          // Focus on open/switch, except on touch (keyboard).
                          autoFocus={!isTouchDevice}
                        />
                      </>
                    )
                  )}
                </>
              )}
            </div>

            <TicketSidePanel ticket={openTicket} members={memberSet} activities={panelActivities} onClose={() => setOpenTicket(undefined)} onExpandChange={setTicketExpanded} actions={ticketActions} />
            <MountWhenOpened open={creatingChannel}>
              <NewChannelDialog
                open={creatingChannel}
                onOpenChange={setCreatingChannel}
                connectedCoordinates={connectedCoordinates}
                onCreateText={handleCreateTextChannel}
                onCreateRepository={handleCreateRepositoryChannel}
                ranked={folded?.rankedRoster === true}
                categories={newChannelCategories}
              />
            </MountWhenOpened>
            <MountWhenOpened open={createEventOpen}>
              <Suspense fallback={null}>
                <CreateEventDialog
                  calendar={calendar}
                  open={createEventOpen}
                  onOpenChange={setCreateEventOpen}
                />
              </Suspense>
            </MountWhenOpened>
            </ComposerBoundsProvider>

            {/* Forums read posts as a page, so the thread drawer stays shut. */}
            <ThreadPanelSlot open={Boolean(threadRoot) && presentation !== "feed"} expanded={threadExpanded}>
              {lastThreadRoot && channel && presentation !== "feed" && (
                <ThreadPanel
                  root={lastThreadRoot}
                  rootTitle={subjectOf(lastThreadRoot)}
                  transport={transport}
                  relayUrl="dm"
                  groupId={channel.idHex}
                  canWrite={canWrite}
                  postNotice={commentNotice}
                  mentionPubkeys={memberPubkeys}
                  botCommands
                  conversationRelays={community?.relays}
                  encryptAttachments
                  disappearingTimer={resolveMessageTimer}
                  autoFocus={threadAutoFocus}
                  open={Boolean(threadRoot)}
                  onClose={closeThread}
                  onExpandChange={setThreadExpanded}
                />
              )}
            </ThreadPanelSlot>


            <div
              className={cn(
                "overflow-hidden",
                "absolute inset-0 z-20 sidebar:static sidebar:z-auto",
                "sidebar:shrink-0 sidebar:w-0 sidebar:transition-[width] sidebar:duration-200 sidebar:ease-out [[data-pane-resizing]_&]:transition-none",
                membersOpen ? "" : "pointer-events-none sidebar:pointer-events-auto",
                membersVisible && "sidebar:w-[var(--member-list-w,16.75rem)]",
                !membersMotion.animate && "sidebar:!transition-none",
              )}
            >
              <div
                className={cn(
                  "relative h-full flex w-full sidebar:w-[var(--member-list-w,16.75rem)] transition-transform duration-200 ease-out",
                  membersOpen ? "transform-none" : "translate-x-full",
                  membersVisible ? "sidebar:transform-none" : "sidebar:translate-x-full",
                  !membersMotion.animate && "sidebar:!transition-none",
                )}
              >
                <div aria-hidden className="absolute inset-0 -z-10 bg-background sidebar:hidden" />
                {membersVisible && <PaneResizeHandle pane="member" />}
                {/* Built on first open: hidden off-screen on touch, it re-rendered every row with the page. */}
                <MountWhenOpened open={membersVisible || membersOpen}>
                <CommunityBoosters listings={discoverListings} members={memberSet} enabled={membersVisible || membersOpen}>
                <MemberList
                  admins={panelAdmins}
                  members={panelMembers}
                  currentUserPubkey={user?.pubkey}
                  roleSections={panelSections}
                  awaiting={awaitingApprovalList}
                  onAddMembers={addableChannelRoles.length > 0 ? openAddMembers : undefined}
                  onInvite={user && !dissolved ? openInvite : undefined}
                  onClose={closeMembers}
                  loading={rosterLoading}
                />
                </CommunityBoosters>
                </MountWhenOpened>
              </div>
            </div>
          </div>
        </>)}
      </ChatShell>

      {grantReview.dialog}
      {/* Dialogs are built on first open (MountWhenOpened). */}
      <MountWhenOpened open={aboutOpen}>
        {community && (
          <CommunityAboutDialog
            open={aboutOpen}
            onOpenChange={setAboutOpen}
            communityId={community.idHex}
            name={folded?.metadata?.name?.trim() || community.name}
            description={folded?.metadata?.description?.trim() ?? ""}
            icon={folded?.metadata?.icon}
            banner={folded?.metadata?.banner}
            owner={folded?.ownerHex}
            channels={folded?.channels}
          />
        )}
      </MountWhenOpened>
      <MountWhenOpened open={inviteOpen}>
        <InviteDialog community={community} open={inviteOpen} onOpenChange={setInviteOpen} canCreateLink={iAmAdminOrOwner} />
      </MountWhenOpened>
      <AlertDialog open={confirmingDissolve} onOpenChange={setConfirmingDissolve}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage id="concordPage.dissolve.confirmTitle" defaultMessage="Dissolve community?" />
            </AlertDialogTitle>
            <AlertDialogDescription>
              <FormattedMessage
                id="concordPage.dissolve.confirm"
                defaultMessage="Permanently dissolve this community for everyone? This cannot be undone. Your invite links will be revoked and your Discover listings removed."
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <FormattedMessage {...common.cancel} />
            </AlertDialogCancel>
            <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={() => void handleDissolve()}>
              <FormattedMessage id="concordPage.dissolve.confirmAction" defaultMessage="Dissolve" />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {panelChannel?.isPrivate && (
        <MountWhenOpened open={addMembersOpen}>
          <AddChannelMembersDialog
            open={addMembersOpen}
            onOpenChange={setAddMembersOpen}
            channelName={panelChannel.name}
            candidates={addMemberCandidates}
            roles={addableChannelRoles}
            onAdd={(pk, roleId) => handleToggleRole(pk, roleId, true)}
            isAdding={roleIntent.isPending}
            hasRole={(pk, roleId) => roleIntent.rolesFor(pk).includes(roleId)}
            holdsKey={privateChannelsHere.some((c) => c.idHex === panelChannel.idHex && c.heldByMe)}
          />
        </MountWhenOpened>
      )}
      <MountWhenOpened open={communityDiscoverOpen}>
        <CommunityDiscoverDialog
          open={communityDiscoverOpen}
          onOpenChange={setCommunityDiscoverOpen}
          community={community}
          members={memberSet}
        />
      </MountWhenOpened>
      <MountWhenOpened open={shareDiscoverOpen}>
        <ShareToDiscoverDialog
          open={shareDiscoverOpen}
          onOpenChange={setShareDiscoverOpen}
          communityId={community?.idHex}
        />
      </MountWhenOpened>
      <MountWhenOpened open={banTargets !== null}>
        <BanMemberDialog
          targets={banTargets}
          willRotate={banWillRotate}
          onClose={() => setBanTarget(null)}
          onConfirm={runBan}
        />
      </MountWhenOpened>
      <MountWhenOpened open={nicknameTarget !== null}>
        {nicknameTarget && (
          <Suspense fallback={null}>
          <MemberNicknameDialog
            open
            pubkey={nicknameTarget}
            self={nicknameTarget === user?.pubkey}
            initial={standing.nicknames.get(nicknameTarget) ?? ""}
            initialPicture={standing.pictures.get(nicknameTarget)}
            onOpenChange={(next) => !next && setNicknameTarget(null)}
            onSubmit={(nick, picture) => standing.setNickname(nicknameTarget, nick, picture)}
          />
          </Suspense>
        )}
      </MountWhenOpened>
      <MountWhenOpened open={timeoutTarget !== null}>
        {timeoutTarget && (
          <MemberTimeoutDialog
            open
            pubkey={timeoutTarget}
            onOpenChange={(next) => !next && setTimeoutTarget(null)}
            onSubmit={(secs) => standing.timeout(timeoutTarget, secs)}
          />
        )}
      </MountWhenOpened>
      <MountWhenOpened open={kickTargets !== null}>
        <KickMembersDialog
          targets={kickTargets}
          onClose={() => setKickTarget(null)}
          onConfirm={runKick}
        />
      </MountWhenOpened>
      {voiceSwitchDialog}
      <MountWhenOpened open={rotateKeysOpen}>
        <RotateKeysDialog
          open={rotateKeysOpen}
          memberCount={memberPubkeys.length}
          privateChannelCount={community?.privateChannels.length ?? 0}
          strandsForeignLinks={rotateStrandsForeignLinks}
          upgrade={legacyControl}
          onClose={() => setRotateKeysOpen(false)}
          onConfirm={runRotateKeys}
        />
      </MountWhenOpened>
      <MountWhenOpened open={Boolean(duplicating)}>
        <DuplicateChannelDialog
          open={Boolean(duplicating)}
          source={duplicating?.name ?? ""}
          onOpenChange={(next) => !next && setDuplicating(null)}
          onSubmit={(name) => (duplicating ? runDuplicate(duplicating, name) : Promise.resolve())}
        />
      </MountWhenOpened>
      <MountWhenOpened open={Boolean(categoryPrompt)}>
        <CategoryNameDialog
          open={Boolean(categoryPrompt)}
          initial={categoryPrompt?.initial ?? ""}
          count={categoryPrompt?.channels.length ?? 0}
          onOpenChange={(next) => !next && setCategoryPrompt(null)}
          onSubmit={(name) => {
            if (!categoryPrompt) return;
            if (!rankedControls.ranked) return void refileCategory(categoryPrompt.channels, name);
            void nameCategory({ channelIds: categoryPrompt.channels.map((c) => c.idHex), categoryId: categoryPrompt.categoryId, name }).catch((e: unknown) =>
              toast({
                title: t({ id: "rankedCategory.saveFailed", defaultMessage: "Couldn't save the category" }),
                description: e instanceof Error ? e.message : undefined,
                variant: "destructive",
              }),
            );
          }}
          ranked={rankedControls.ranked}
        />
      </MountWhenOpened>
      {rankedControls.dialog}
      </ConcordMediaHold>
      </MentionRosterContext.Provider>
    </MemberActionsContext.Provider>
    </CommunityPicturesContext.Provider>
    </CommunityNicknamesContext.Provider>
    </MemberRolesContext.Provider>
    </ChannelNavContext.Provider>
  );
}
