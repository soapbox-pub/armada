import { AtSign, Bot, ChevronDown, Copy, Crown, Gem, IdCard, MessageSquareText, MoreVertical, Music, Search, Smile, UserCog, UserPlus, X } from "lucide-react";

import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { BoostersContext } from "@/components/chat/boostersContext";
import { BotPill } from "@/components/BotPill";
import { DeferredRow } from "@/components/DeferredRow";
import { ProfilePreviewCard } from "@/components/chat/ProfilePreviewCard";
import { StatusDialog } from "@/components/dialogs/StatusDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmojifiedText } from "@/components/chat/CustomEmoji";
import { UserModerationMenuSection } from "@/components/chat/ModerationMenuSection";
import { RolePickerItems } from "@/components/chat/RolePickerItems";
import { useUserModeration } from "@/hooks/useUserModeration";
import { DisplayName } from "@/components/DisplayName";
import { ChatSearchBar } from "@/components/chat/ChatSearchBar";
import { useAuthor } from "@/hooks/useAuthor";
import { useStableCallback } from "@/hooks/useStableCallback";
import { useIsTouch } from "@/hooks/useIsMobile";
import { useOpenContextMenu } from "@/hooks/useMenuSheet";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useMutedPubkeys } from "@/hooks/useMuteList";
import { useOrderHeldOffTop } from "@/hooks/useOrderHeldOffTop";
import { useMemberNameOrder, useMemberSearch } from "@/hooks/useMemberSearch";
import { useScopedIdentity } from "@/hooks/useScopedDisplayName";
import { isStatusExpired, useUserStatus } from "@/hooks/useUserStatus";
import { requestMention } from "@/hooks/useMentionBus";
import { toast } from "@/hooks/useToast";
import { tryNpubEncode } from "@/lib/safeNip19";
import { cn } from "@/lib/utils";
import { writeClipboardText } from "@/lib/clipboard";
import { FormattedMessage, t, useIntl } from "@/i18n";

import type { Nip29Admin } from "@/lib/nip29";
import type { ComponentType, ReactNode } from "react";
import { UserAvatar } from "@/components/UserAvatar";
import { useMergedRefs, useScrollFade } from "@/hooks/useScrollFade";

const ROLE_OWNER = "owner";
/** Buzz roles carried on the 39002 members event. */
const ROLE_BOT = "bot";
const ROLE_GUEST = "guest";

/** Menu primitives shared by the ⋮ dropdown and right-click menu (compatible Radix props). */
interface MenuParts {
  Item: ComponentType<{ className?: string; onSelect?: (e: Event) => void; children?: ReactNode }>;
  Separator: ComponentType<{ className?: string }>;
  Sub: ComponentType<{ children?: ReactNode }>;
  SubTrigger: ComponentType<{ className?: string; children?: ReactNode }>;
  SubContent: ComponentType<{ className?: string; children?: ReactNode }>;
  CheckboxItem: ComponentType<{
    className?: string;
    checked?: boolean;
    disabled?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    onSelect?: (e: Event) => void;
    children?: ReactNode;
  }>;
}

const roleTint = (color: number) => `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;

/** Device-local: which roster sections (role id, or "admins"/"members") are folded. */
const COLLAPSED_SECTIONS_KEY = "armada:memberSectionsCollapsed";
const NO_COLLAPSED: string[] = [];
const ADMINS_SECTION = "admins";
const MEMBERS_SECTION = "members";
const AWAITING_SECTION = "awaiting";
const NO_AWAITING: readonly string[] = [];

/**
 * A row reports its card or menu opening and closing, so the list keeps that member in
 * the section it opened in: granting a hoisted Role refiles them, and the remount would
 * close the menu mid-grant.
 */
type HoldRow = (pubkey: string, section: string, open: boolean) => void;
const HoldRowContext = createContext<HoldRow | null>(null);

function SectionHeader({ collapsed, onToggle, color, children }: {
  collapsed: boolean;
  onToggle: () => void;
  color?: number;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      onClick={onToggle}
      // As the sidebar's categories: the chevron in the avatar column, the label on the names'.
      className="flex h-8 touch:h-11 w-full items-center gap-3 px-2 text-left text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex w-8 shrink-0 justify-center">
        <ChevronDown aria-hidden className={cn("size-3 transition-transform", collapsed && "-rotate-90")} />
      </span>
      <h3
        className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wider"
        style={color ? { color: roleTint(color) } : undefined}
      >
        {children}
      </h3>
    </button>
  );
}

/** The row's ⋮: a dropdown with a pointer; on touch, the sheet a hold on the row opens. */
function MemberMenuButton({ label, renderItems, onOpenChange }: {
  label: string;
  renderItems: () => ReactNode;
  onOpenChange: (open: boolean) => void;
}) {
  const isTouch = useIsTouch();
  const openMenu = useOpenContextMenu();
  const className = "size-8 shrink-0 touch:size-11 opacity-0 group-hover:opacity-100 touch:opacity-100 data-[state=open]:opacity-100 text-muted-foreground hover:text-foreground";
  if (isTouch && openMenu) {
    return (
      <Button variant="ghost" size="icon" aria-label={label} className={className} onClick={openMenu}>
        <MoreVertical className="size-3.5" />
      </Button>
    );
  }
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={label} className={className}>
          <MoreVertical className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {renderItems()}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ROW_MIN_H = 48;
/**
 * Offscreen rows are viewport-gated at every roster size: each row's `useAuthor`
 * demands a profile, so ungated rows put a kind-0 REQ for the whole roster on
 * the wire alongside the room's first chat REQ. Searches render every row (the
 * matcher reads names a row populates once mounted).
 */

interface MemberRowProps {
  pubkey: string;
  /** The section the row is filed in (a role id, or one of the fixed sections). */
  section: string;
  roles?: string[];
  /** Live presence dot (Buzz relays). Undefined = unknown (no dot). */
  presence?: "online" | "away";
  currentUserPubkey?: string;
  /** Per-server nickname/label editor (viewer's own row only). */
  onEditProfile?: () => void;
  /** Buzz relays: kind 41010. */
  onMessage?: (pubkey: string) => void;
}

const MemberRow = memo(function MemberRow({
  pubkey,
  section,
  roles,
  presence,
  currentUserPubkey,
  onEditProfile,
  onMessage,
}: MemberRowProps) {
  const intl = useIntl();
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const { displayName, color } = useScopedIdentity(pubkey, metadata);
  const status = useUserStatus(pubkey).data?.status;
  const rawMusicStatus = useUserStatus(pubkey, "music").data?.status;
  // NIP-40 expiration passed: the track ended.
  const musicStatus = isStatusExpired(rawMusicStatus) ? undefined : rawMusicStatus;
  const [statusOpen, setStatusOpen] = useState(false);
  const moderation = useUserModeration(pubkey);
  const boosting = useContext(BoostersContext).has(pubkey);
  const holdRow = useContext(HoldRowContext);
  // The card (avatar and name each have one), the ⋮ menu and the right-click menu.
  const openSurfaces = useRef(new Set<string>()).current;
  const trackOpen = useStableCallback((surface: string, open: boolean) => {
    const wasOpen = openSurfaces.size > 0;
    if (open) openSurfaces.add(surface);
    else openSurfaces.delete(surface);
    if (wasOpen !== openSurfaces.size > 0) holdRow?.(pubkey, section, !wasOpen);
  });
  useEffect(() => () => {
    if (openSurfaces.size > 0) holdRow?.(pubkey, section, false);
  }, [openSurfaces, holdRow, pubkey, section]);

  const roleSet = new Set((roles ?? []).map((r) => r.toLowerCase()));
  const isOwner = roleSet.has(ROLE_OWNER);
  const isSelf = currentUserPubkey === pubkey;

  const copyNpub = () => {
    const npub = tryNpubEncode(pubkey);
    if (!npub) return;
    writeClipboardText(npub).then(
      () => toast({ title: t({ id: "memberList.copiedNpub", defaultMessage: "Copied npub" }) }),
      () => toast({ title: t({ id: "memberList.copyFailed", defaultMessage: "Copy failed" }), variant: "destructive" }),
    );
  };

  const { rolePicker } = moderation;

  const renderMenuItems = ({ Item, Separator, Sub, SubTrigger, SubContent, CheckboxItem }: MenuParts) => (
    <>
      <Item onSelect={() => requestMention(pubkey)}>
        <AtSign className="size-4" />
        <FormattedMessage id="memberList.mention" defaultMessage="Mention" />
      </Item>
      {onMessage && !isSelf && (
        <Item onSelect={() => onMessage(pubkey)}>
          <MessageSquareText className="size-4" />
          <FormattedMessage id="memberList.message" defaultMessage="Message" />
        </Item>
      )}
      <Item onSelect={copyNpub}>
        <Copy className="size-4" />
        <FormattedMessage id="memberList.copyNpub" defaultMessage="Copy npub" />
      </Item>

      {isSelf && (
        <Item onSelect={() => setStatusOpen(true)}>
          <Smile className="size-4" />
          <FormattedMessage id="memberList.setStatus" defaultMessage="Set status" />
        </Item>
      )}

      {isSelf && onEditProfile && (
        <Item onSelect={onEditProfile}>
          <IdCard className="size-4" />
          <FormattedMessage id="memberList.serverIdentity" defaultMessage="Server identity" />
        </Item>
      )}

      {rolePicker && (
        <>
          <Separator />
          <Sub>
            <SubTrigger>
              <UserCog className="size-4" />
              <FormattedMessage id="memberList.roles" defaultMessage="Roles" />
            </SubTrigger>
            <SubContent className="w-56 max-h-72 overflow-y-auto">
              <RolePickerItems
                CheckboxItem={CheckboxItem}
                pubkey={pubkey}
                catalog={rolePicker.catalog}
                heldRoleIds={rolePicker.heldRoleIds}
                isToggling={rolePicker.isToggling}
                onToggle={rolePicker.onToggle}
              />
            </SubContent>
          </Sub>
        </>
      )}

      {moderation.actions.length > 0 && (
        <>
          {!rolePicker && <Separator />}
          <UserModerationMenuSection parts={{ Item, Sub, SubTrigger, SubContent, Separator }} actions={moderation.actions} />
        </>
      )}
    </>
  );

  return (
    <>
    <ContextMenu onOpenChange={(open) => trackOpen("context", open)}>
    <ContextMenuTrigger className="block">
    {/* The cut hover fill is an ::after, not the row's own clip-path, which would crop an
        Ultra avatar frame's glow above and below; ::before is the gutter tick. The fill (and
        the isolation keeping it under the row) exists only while hovered. */}
    <div className="member-row gutter-tick group flex items-center gap-3 px-2 py-1 touch:py-1.5 transition-colors hover:text-foreground hover:isolate after:hidden after:pointer-events-none after:absolute after:inset-0 after:-z-10 after:clip-corner-lg after:bg-accent/50 hover:after:block">
      <ProfilePreviewCard pubkey={pubkey} onOpenChange={(open) => trackOpen("avatar", open)}>
        <button type="button" className="relative shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <UserAvatar
            pubkey={pubkey}
            metadata={metadata}
            imeta={author.data?.imeta?.picture}
            name={displayName}
            className="size-8 cursor-pointer transition-opacity hover:opacity-90"
            fallbackClassName="text-3xs"
          />
          {presence && (
            <span
              aria-label={presence === "online"
                ? intl.formatMessage({ id: "memberList.online", defaultMessage: "Online" })
                : intl.formatMessage({ id: "memberList.away", defaultMessage: "Away" })}
              className={cn(
                "absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-[hsl(var(--chrome))]",
                presence === "online" ? "bg-success" : "bg-warning",
              )}
            />
          )}
        </button>
      </ProfilePreviewCard>
      <ProfilePreviewCard pubkey={pubkey} onOpenChange={(open) => trackOpen("name", open)}>
        <button
          type="button"
          className="min-w-0 flex-1 text-left focus:outline-none"
        >
          <span
            className="block text-sm truncate"
            style={color ? { color } : undefined}
          >
            {/* A Concord role colour outranks the Ultra name style. */}
            <DisplayName pubkey={pubkey} name={displayName} ultra={color ? false : "list"} />
            {boosting && (
              <span
                role="img"
                title={intl.formatMessage({ id: "memberList.booster", defaultMessage: "Boosting this community" })}
                aria-label={intl.formatMessage({ id: "memberList.booster", defaultMessage: "Boosting this community" })}
                className="ml-1 inline-flex align-[-0.125em] text-[#ff73fa]"
              >
                <Gem className="size-3" aria-hidden />
              </span>
            )}
          </span>
          {status?.content && (
            <span
              className="block text-xs text-muted-foreground truncate"
              title={status.content}
            >
              <EmojifiedText tags={status.event.tags}>{status.content}</EmojifiedText>
            </span>
          )}
          {musicStatus?.content && (
            <span
              className="flex items-center gap-1 text-xs text-muted-foreground truncate"
              title={musicStatus.content}
            >
              <Music className="size-3 shrink-0" />
              <span className="truncate">
                <EmojifiedText tags={musicStatus.event.tags}>{musicStatus.content}</EmojifiedText>
              </span>
            </span>
          )}
        </button>
      </ProfilePreviewCard>
      {/* Marks, not pills: the section a row sits under already says Admin, and a
          pill per row crowds the name. Owner and bots keep an icon with its name for readers. */}
      {isOwner ? (
        <span
          role="img"
          title={intl.formatMessage({ id: "memberList.role.owner", defaultMessage: "Owner" })}
          aria-label={intl.formatMessage({ id: "memberList.role.owner", defaultMessage: "Owner" })}
          className="shrink-0 text-amber-500"
        >
          <Crown className="size-3.5" aria-hidden />
        </span>
      ) : roleSet.has(ROLE_BOT) ? (
        <span
          role="img"
          title={intl.formatMessage({ id: "memberList.role.agent", defaultMessage: "Agent" })}
          aria-label={intl.formatMessage({ id: "memberList.role.agent", defaultMessage: "Agent" })}
          className="shrink-0 text-sky-500"
        >
          <Bot className="size-3.5" aria-hidden />
        </span>
      ) : roleSet.has(ROLE_GUEST) ? (
        <span className="shrink-0 text-2xs text-muted-foreground">
          <FormattedMessage id="memberList.role.guest" defaultMessage="Guest" />
        </span>
      ) : null}
      <BotPill metadata={metadata} className="bg-transparent px-0 [&>svg]:size-3.5" labelClassName="sr-only" />
      <MemberMenuButton
        onOpenChange={(open) => trackOpen("menu", open)}
        label={intl.formatMessage({ id: "memberList.manage", defaultMessage: "Manage {name}" }, { name: displayName })}
        renderItems={() => renderMenuItems({
          Item: DropdownMenuItem,
          Separator: DropdownMenuSeparator,
          Sub: DropdownMenuSub,
          SubTrigger: DropdownMenuSubTrigger,
          SubContent: DropdownMenuSubContent,
          CheckboxItem: DropdownMenuCheckboxItem,
        })}
      />
    </div>
    </ContextMenuTrigger>
    <ContextMenuContent
      className="min-w-56"
      sheetIdentity={{
        lead: (
          <UserAvatar
            pubkey={pubkey}
            metadata={metadata}
            imeta={author.data?.imeta?.picture}
            name={displayName}
            alt=""
            className="size-10 shrink-0"
            fallbackClassName="text-xs"
          />
        ),
        title: <DisplayName pubkey={pubkey} name={displayName} />,
      }}
    >
      {renderMenuItems({
        Item: ContextMenuItem,
        Separator: ContextMenuSeparator,
        Sub: ContextMenuSub,
        SubTrigger: ContextMenuSubTrigger,
        SubContent: ContextMenuSubContent,
        CheckboxItem: ContextMenuCheckboxItem,
      })}
    </ContextMenuContent>
    </ContextMenu>
    {isSelf && <StatusDialog open={statusOpen} onOpenChange={setStatusOpen} />}
    {moderation.dialogs}
    </>
  );
});

interface MemberListProps {
  admins: Nip29Admin[];
  members: string[];
  currentUserPubkey?: string;
  /** Per-member role labels (Buzz: member/guest/bot). */
  memberRoles?: Record<string, string>;
  /** Live presence (Buzz: ephemeral kind-20001 heartbeats). */
  presence?: Record<string, "online" | "away">;
  onClose?: () => void;
  onEditProfile?: () => void;
  /** Buzz relays: kind 41010. */
  onMessage?: (pubkey: string) => void;
  /** Hoisted role sections above Admins; their members appear only there. */
  roleSections?: Array<{ id: string; name: string; color: number; members: string[] }>;
  /** Concord, while approval to post is on: members who can read but not yet post, filed last. */
  awaiting?: readonly string[];
  /** Concord: add-members for the active private channel; set only when the viewer may grant access. */
  onAddMembers?: () => void;
  /** Concord, on phones only: desktop keeps inviting in the menus beside the always-shown list. */
  onInvite?: () => void;
  className?: string;
  /**
   * The roster is still arriving: headings hold their counts (a partial count that
   * then jumps reads as a different list) and placeholder rows end the list.
   */
  loading?: boolean;
}

/**
 * Right-hand member panel. Memoized: the page re-renders on every store write
 * and a roster render walks a row per member.
 */
export const MemberList = memo(function MemberList({
  admins,
  members,
  currentUserPubkey,
  memberRoles,
  presence,
  onClose,
  onEditProfile,
  onMessage,
  roleSections,
  awaiting = NO_AWAITING,
  onAddMembers,
  onInvite,
  className,
  loading = false,
}: MemberListProps) {
  const intl = useIntl();
  const { mutedPubkeys } = useMutedPubkeys();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery("");
  }, []);
  const [held, setHeld] = useState<{ pubkey: string; section: string } | null>(null);
  const holdRow = useCallback<HoldRow>((pubkey, section, open) => {
    setHeld((h) => (open ? { pubkey, section } : h?.pubkey === pubkey ? null : h));
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fadeRef = useScrollFade<HTMLDivElement>();
  const listRef = useMergedRefs<HTMLDivElement>(scrollRef, fadeRef);
  const [collapsedList, setCollapsedList] = useLocalStorage<string[]>(COLLAPSED_SECTIONS_KEY, NO_COLLAPSED);
  const collapsedSet = useMemo(() => new Set(collapsedList), [collapsedList]);
  const toggleSection = useCallback((id: string) => {
    setCollapsedList((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, [setCollapsedList]);

  const adminMap = new Map(admins.map((a) => [a.pubkey, a.roles] as const));
  // Stable arrays so memoized rows get stable `roles` identities.
  const buzzRoles = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const [pubkey, role] of Object.entries(memberRoles ?? {})) m.set(pubkey, [role]);
    return m;
  }, [memberRoles]);
  const sectioned = new Set((roleSections ?? []).flatMap((s) => s.members));
  const awaitingSet = new Set(awaiting);
  const byName = useMemberNameOrder(intl.locale);
  // Owner first, then by name (`p` tag and grant order mean nothing to a reader).
  const isOwnerRole = (a: Nip29Admin) => a.roles.some((r) => r.toLowerCase() === "owner");
  // Muted people leave the roster entirely, filtered at the source so counts and
  // empty states agree.
  const sortedAdmins = [...admins]
    .filter((a) => !mutedPubkeys.has(a.pubkey))
    .sort((a, b) => {
      const ao = isOwnerRole(a) ? 0 : 1;
      const bo = isOwnerRole(b) ? 0 : 1;
      return ao - bo || byName(a.pubkey, b.pubkey);
    });
  const allRegulars = members
    .filter((pubkey) => !adminMap.has(pubkey) && !mutedPubkeys.has(pubkey))
    .sort(byName);

  const roster = useMemo(
    () => [...sortedAdmins.map((a) => a.pubkey), ...allRegulars],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sortedAdmins.map((a) => a.pubkey).join(","), allRegulars.join(",")],
  );
  // Section-only members order among themselves, after the roster.
  const sectionOnly = (roleSections ?? []).flatMap((s) => s.members).filter((pk) => !roster.includes(pk)).sort(byName);
  const sectionOnlyKey = sectionOnly.join(",");
  const liveOrder = useMemo(
    () => (sectionOnly.length > 0 ? [...roster, ...sectionOnly] : roster),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roster, sectionOnlyKey],
  );
  const shownOrder = useOrderHeldOffTop(liveOrder, scrollRef);
  const rank = useMemo(() => new Map(shownOrder.map((pk, i) => [pk, i] as const)), [shownOrder]);
  const byRank = (a: string, b: string) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || byName(a, b);
  const matched = useMemberSearch(roster, query);
  const searching = matched !== null;
  const virtualize = !searching;
  // A search shows its matches whatever is folded.
  const isCollapsed = (id: string) => !searching && collapsedSet.has(id);

  let visibleAdmins = sortedAdmins
    .filter((a) => !sectioned.has(a.pubkey) && (!matched || matched.has(a.pubkey)))
    .sort((a, b) => byRank(a.pubkey, b.pubkey));
  let regulars = allRegulars
    .filter((pubkey) => !sectioned.has(pubkey) && !awaitingSet.has(pubkey) && (!matched || matched.has(pubkey)))
    .sort(byRank);
  let waiting = allRegulars
    .filter((pubkey) => !sectioned.has(pubkey) && awaitingSet.has(pubkey) && (!matched || matched.has(pubkey)))
    .sort(byRank);
  let visibleSections = (roleSections ?? []).map((section) => ({
    ...section,
    members: section.members
      .filter((pubkey) => !mutedPubkeys.has(pubkey) && (!matched || matched.has(pubkey)))
      .sort(byRank),
  }));

  // A member whose card or menu is open stays where it opened until it closes.
  if (held) {
    const { pubkey: pk, section: to } = held;
    const from = visibleSections.find((s) => s.members.includes(pk))?.id
      ?? (visibleAdmins.some((a) => a.pubkey === pk) ? ADMINS_SECTION
        : regulars.includes(pk) ? MEMBERS_SECTION
        : waiting.includes(pk) ? AWAITING_SECTION
        : undefined);
    const fixed = to === ADMINS_SECTION || to === MEMBERS_SECTION || to === AWAITING_SECTION;
    // Not when they've left the list (kicked, muted, out of the search) or the Role is gone.
    if (from && from !== to && (fixed || visibleSections.some((s) => s.id === to))) {
      const out = (list: string[]) => list.filter((p) => p !== pk);
      const into = (list: string[]) => [...list, pk].sort(byRank);
      visibleAdmins = visibleAdmins.filter((a) => a.pubkey !== pk);
      regulars = out(regulars);
      waiting = out(waiting);
      visibleSections = visibleSections
        .map((s) => ({ ...s, members: s.id === to ? into(s.members) : out(s.members) }))
        // A section only they were filed in waits for them rather than showing empty.
        .filter((s) => s.id !== from || s.members.length > 0);
      if (to === ADMINS_SECTION) {
        visibleAdmins = [...visibleAdmins, { pubkey: pk, roles: adminMap.get(pk) ?? [] }]
          .sort((a, b) => byRank(a.pubkey, b.pubkey));
      }
      if (to === MEMBERS_SECTION) regulars = into(regulars);
      if (to === AWAITING_SECTION) waiting = into(waiting);
    }
  }
  const noMatches =
    searching &&
    visibleAdmins.length === 0 &&
    regulars.length === 0 &&
    waiting.length === 0 &&
    visibleSections.every((section) => section.members.length === 0);

  const searchLabel = intl.formatMessage({ id: "memberList.search", defaultMessage: "Search members" });

  return (
    <HoldRowContext.Provider value={holdRow}>
    <aside
      className={cn(
        "group/members relative flex flex-col flex-1 min-w-0 overflow-hidden",
        "mt-stack sidebar:mt-3 mb-2 sidebar:mb-3 mx-gutter sidebar:ml-0 p-2 clip-panel bg-chrome",
        className,
      )}
    >
      {/* A 48px header: the total (held while the roster loads) and a search, shown on
          hover (always on touch), that slides over the header. */}
      {/* overflow-clip, not hidden: a hidden box can still scroll, and focusing the field as
          it slides in scrolled the header sideways. */}
      <div className="relative -mx-2 -mt-2 mb-1 flex h-12 touch:h-[3.25rem] shrink-0 items-center gap-1 overflow-clip pl-4 pr-2">
        <h3 className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {loading ? (
            <FormattedMessage id="memberList.title" defaultMessage="Members" />
          ) : (
            <FormattedMessage id="memberList.heading" defaultMessage="Members · {count}" values={{ count: roster.length }} />
          )}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          aria-label={searchLabel}
          aria-pressed={searchOpen}
          className="size-8 touch:size-11 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/members:opacity-100 focus-visible:opacity-100 touch:opacity-100"
          onClick={() => setSearchOpen(true)}
        >
          <Search className="size-4" />
        </Button>
        {onClose && (
          <Button variant="ghost" size="icon" aria-label={intl.formatMessage({ id: "memberList.close", defaultMessage: "Close members" })} className="size-8 touch:size-11 shrink-0 sidebar:hidden" onClick={onClose}>
            <X className="size-4" />
          </Button>
        )}
        <ChatSearchBar
          open={searchOpen}
          value={query}
          onChange={setQuery}
          onClose={closeSearch}
          placeholder={searchLabel}
          label={searchLabel}
          className="left-0 sidebar:left-0"
        />
      </div>
      {onInvite && (
        <button
          type="button"
          onClick={onInvite}
          className="sidebar:hidden flex w-full shrink-0 items-center gap-2 px-2 py-1 touch:py-1.5 mb-1 clip-corner-lg text-left text-sm text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <UserPlus className="size-4" aria-hidden />
          </span>
          <FormattedMessage id="memberList.invitePeople" defaultMessage="Invite people" />
        </button>
      )}
      {onAddMembers && (
        <button
          type="button"
          onClick={onAddMembers}
          className="flex w-full shrink-0 items-center gap-2 px-2 py-1 touch:py-1.5 mb-1 clip-corner-lg text-left text-sm text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <UserPlus className="size-4" aria-hidden />
          </span>
          <FormattedMessage id="memberList.addMembers" defaultMessage="Add members" />
        </button>
      )}


      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto scrollbar-hidden scroll-fade fade-on-chrome">
      {noMatches && (
        <p className="px-2 py-3 text-xs text-muted-foreground">
          <FormattedMessage
            id="memberList.noMatches"
            defaultMessage="No members match “{query}”."
            values={{ query: query.trim() }}
          />
        </p>
      )}
      {/* Every section opens with the same 40px heading band: under the search, the
          first member row lands on the 168px line (banner bottom, first community). */}
      {visibleAdmins.length > 0 && (
        <>
          <SectionHeader collapsed={isCollapsed(ADMINS_SECTION)} onToggle={() => toggleSection(ADMINS_SECTION)}>
            {loading ? (
              <FormattedMessage id="memberList.adminsLabel" defaultMessage="Admins" />
            ) : (
              <FormattedMessage
                id="memberList.adminsHeading"
                defaultMessage="Admins · {count}"
                values={{ count: visibleAdmins.length }}
              />
            )}
          </SectionHeader>
          {!isCollapsed(ADMINS_SECTION) && visibleAdmins.map((admin) => (
            <DeferredRow key={admin.pubkey} active={virtualize} minHeight={ROW_MIN_H} rootRef={scrollRef}>
            <MemberRow
              pubkey={admin.pubkey}
              section={ADMINS_SECTION}
              roles={admin.roles}
              presence={presence?.[admin.pubkey]}
              currentUserPubkey={currentUserPubkey}
              onEditProfile={onEditProfile}
              onMessage={onMessage}
            />
            </DeferredRow>
          ))}
        </>
      )}

      {visibleSections.map((section) =>
        !searching || section.members.length > 0 ? (
          <div key={section.id}>
            <SectionHeader collapsed={isCollapsed(section.id)} onToggle={() => toggleSection(section.id)} color={section.color}>
              {loading ? section.name : `${section.name} · ${section.members.length}`}
            </SectionHeader>
            {!isCollapsed(section.id) && section.members.map((pubkey) => (
              <DeferredRow key={pubkey} active={virtualize} minHeight={ROW_MIN_H} rootRef={scrollRef}>
              <MemberRow
                pubkey={pubkey}
                section={section.id}
                roles={adminMap.get(pubkey)}
                presence={presence?.[pubkey]}
                currentUserPubkey={currentUserPubkey}
                onEditProfile={onEditProfile}
                onMessage={onMessage}
              />
              </DeferredRow>
            ))}
          </div>
        ) : null,
      )}

      {(!searching || regulars.length > 0) && (
        <SectionHeader collapsed={isCollapsed(MEMBERS_SECTION)} onToggle={() => toggleSection(MEMBERS_SECTION)}>
          {/* Not "Members": the header already says that; these are the ones without a role section. */}
          {loading ? (
            <FormattedMessage id="memberList.everyoneLabel" defaultMessage="Everyone" />
          ) : (
            <FormattedMessage
              id="memberList.everyoneHeading"
              defaultMessage="Everyone · {count}"
              values={{ count: regulars.length }}
            />
          )}
        </SectionHeader>
      )}
      {isCollapsed(MEMBERS_SECTION) ? null : regulars.length === 0 && !loading ? (
        !searching && (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            <FormattedMessage
              id="memberList.noneVisible"
              defaultMessage="No visible members. The relay may hide the member list."
            />
          </p>
        )
      ) : (
        regulars.map((pubkey) => (
          <DeferredRow key={pubkey} active={virtualize} minHeight={ROW_MIN_H} rootRef={scrollRef}>
          <MemberRow
            pubkey={pubkey}
            section={MEMBERS_SECTION}
            roles={buzzRoles.get(pubkey)}
            presence={presence?.[pubkey]}
            currentUserPubkey={currentUserPubkey}
            onEditProfile={onEditProfile}
            onMessage={onMessage}
          />
          </DeferredRow>
        ))
      )}

      {/* More are on their way: placeholder rows on the member rows' grid. */}
      {loading && !searching && !isCollapsed(MEMBERS_SECTION) && (
        <div aria-hidden>
          {[96, 72, 84].map((w) => (
            <div key={w} className="flex h-10 touch:h-12 items-center gap-3 px-2">
              <Skeleton className="size-8 shrink-0 rounded-full" />
              <Skeleton className="h-3" style={{ width: w }} />
            </div>
          ))}
        </div>
      )}

      {waiting.length > 0 && (
        <>
          <SectionHeader collapsed={isCollapsed(AWAITING_SECTION)} onToggle={() => toggleSection(AWAITING_SECTION)}>
            <FormattedMessage
              id="memberList.awaitingHeading"
              defaultMessage="Awaiting approval · {count}"
              values={{ count: waiting.length }}
            />
          </SectionHeader>
          {!isCollapsed(AWAITING_SECTION) && waiting.map((pubkey) => (
            <DeferredRow key={pubkey} active={virtualize} minHeight={ROW_MIN_H} rootRef={scrollRef}>
            <MemberRow
              pubkey={pubkey}
              section={AWAITING_SECTION}
              roles={buzzRoles.get(pubkey)}
              presence={presence?.[pubkey]}
              currentUserPubkey={currentUserPubkey}
              onEditProfile={onEditProfile}
              onMessage={onMessage}
            />
            </DeferredRow>
          ))}
        </>
      )}
      </div>
    </aside>
    </HoldRowContext.Provider>
  );
});
