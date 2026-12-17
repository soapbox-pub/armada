import { ChevronDown, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { PaneResizeHandle } from "@/components/layout/PaneResizeHandle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { common, FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";
import { useMergedRefs, useScrollFade } from "@/hooks/useScrollFade";

import type { ReactNode } from "react";

interface ChannelSidebarViewProps {
  title: ReactNode;
  subtitle?: ReactNode;
  titleIcon?: ReactNode;
  /**
   * Inline panel below the header and banner (Concord's community menu): a
   * `CollapsibleContent` triggered by `title`, pushing the list down rather than floating.
   */
  titleExpansion?: ReactNode;
  /**
   * Makes the whole header row the button that opens `titleExpansion` (a
   * `SidebarHeaderMenu`): the row lights edge to edge, with the chevron at its end.
   */
  titleMenu?: { open: boolean; onToggle: () => void; label: string; disabled?: boolean };
  banner?: ReactNode;
  /** What the community is about, atop the list on narrow screens (the desktop layout omits it). */
  about?: ReactNode;
  badge?: ReactNode;
  /** Label for the add-channel action; hidden when omitted. */
  addChannelLabel?: string;
  onAddChannel?: () => void;
  addChannelOpen?: boolean;
  /** Disabled "+" placeholder so headers without an add action (e.g. Mesh) line up. */
  addChannelDisabled?: boolean;
  /** Section above the "Channels" label (e.g. Concord's Mentions/Threads). */
  preChannels?: ReactNode;
  /** Sections below "Channels"; each child should be its own `<div className="space-y-0.5">`. */
  postChannels?: ReactNode;
  channelsHeaderExtra?: ReactNode;
  /** Replaces the whole channel section (Concord's Manage community menu, while a section is open). */
  list?: ReactNode;
  children: ReactNode;
  scrollRef?: React.Ref<HTMLDivElement>;
  footer?: ReactNode;
  className?: string;
}

/** Presentational channel-list shell shared by NIP-29 `ChannelSidebar` and Concord's community page. */
export function ChannelSidebarView({
  title,
  subtitle,
  titleIcon,
  titleExpansion,
  titleMenu,
  banner,
  about,
  badge,
  addChannelLabel,
  onAddChannel,
  addChannelOpen,
  addChannelDisabled,
  preChannels,
  postChannels,
  channelsHeaderExtra,
  list,
  children,
  footer,
  className,
  scrollRef,
}: ChannelSidebarViewProps) {
  const intl = useIntl();
  const fadeRef = useScrollFade<HTMLDivElement>();
  const listRef = useMergedRefs<HTMLDivElement>(scrollRef, fadeRef);
  const TitleTag = titleMenu ? "span" : "h2";
  const addLabel = addChannelOpen ? intl.formatMessage(common.cancel) : addChannelLabel;
  const addButton = (onAddChannel || addChannelDisabled) && (
    <Button
      variant="ghost"
      size="icon"
      className="size-8 touch:size-11"
      aria-label={addLabel ?? intl.formatMessage({ id: "channelSidebarView.addChannel", defaultMessage: "Add channel" })}
      aria-expanded={addChannelOpen}
      onClick={onAddChannel}
      disabled={!onAddChannel}
    >
      <Plus className={cn("size-4 transition-transform duration-200", addChannelOpen && "rotate-45")} />
    </Button>
  );

  return (
    <aside
      className={cn(
        // Transparent: the list is a floating panel and the footer (account pill) floats below
        // it on the composer's line, 12 px apart, like the timeline and composer beside them.
        "relative flex flex-col w-[var(--channel-list-w,16rem)] shrink-0",
        "pr-3 sidebar:pr-0 pt-[calc(0.5rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))]",
        "sidebar:pt-[calc(0.75rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))]",
        className,
      )}
    >
      <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden clip-panel bg-chrome">
      {/* The title shares the top bar's band (12-60px) and starts on the icon column; the
          list starts 12px under it, on the content line. On mobile a banner fills a taller
          block as its background. */}
      <HeaderRow
        menu={titleMenu}
        className={cn(
          "relative flex shrink-0 px-4 h-12 touch:h-[3.25rem]",
          banner && "max-sidebar:h-[5.5rem] max-sidebar:pb-3",
          titleIcon || titleMenu ? "items-center" : "flex-col justify-center",
          titleIcon && "gap-1",
          (titleIcon || titleMenu) && banner && "max-sidebar:items-end",
          !(titleIcon || titleMenu) && banner && "max-sidebar:justify-end",
        )}
      >
        {banner && (
          <>
            <div className="sidebar:hidden absolute inset-0 overflow-hidden">{banner}</div>
            <div
              aria-hidden
              className="sidebar:hidden absolute inset-x-0 bottom-0 h-2/3 pointer-events-none bg-gradient-to-t from-[hsl(var(--chrome))] via-[hsl(var(--chrome)/0.7)] to-transparent"
            />
            {/* The title row's whole width opens the menu, so a tap near the chevron isn't
                taken by a banner that opens on tap; the banner keeps the band above. */}
            {titleMenu && !titleMenu.disabled && <div aria-hidden className="sidebar:hidden absolute inset-x-0 bottom-0 h-[3.25rem]" />}
          </>
        )}
        {titleIcon && <div className="relative shrink-0">{titleIcon}</div>}
        <div className="relative min-w-0">
          {/* Reserve the 24px icon line height so text-only titles align identically. */}
          <div className="flex items-center min-h-6">
            {/* Inside the menu button the title is phrasing content, so a span. */}
            <TitleTag className="min-w-0 font-semibold truncate leading-tight tracking-wide text-sm">{title}</TitleTag>
          </div>
          {subtitle && (
            <span className="block text-2xs text-muted-foreground truncate leading-tight">{subtitle}</span>
          )}
          {badge}
        </div>
        {titleMenu && !titleMenu.disabled && (
          <ChevronDown
            aria-hidden
            className={cn(
              "relative ml-auto size-4 shrink-0 text-muted-foreground transition-transform duration-200",
              titleMenu.open && "rotate-180",
            )}
          />
        )}
      </HeaderRow>

      {/* Above the menu, so opening it pushes the list down and leaves the banner in place. */}
      {banner && <div className="hidden sidebar:block h-[5.5rem] shrink-0 overflow-hidden">{banner}</div>}

      {titleExpansion}

      {/* pan-y: a scroller re-allows every pan, letting the browser claim a drawer swipe. */}
      <div ref={listRef} className="flex-1 overflow-y-auto scrollbar-hidden scroll-fade fade-on-chrome touch-pan-y px-2 pt-3 pb-2 flex flex-col">
        {list ?? (<>
        {about && <div className="sidebar:hidden pb-3">{about}</div>}
        {preChannels && <div className="space-y-0.5">{preChannels}</div>}

        <div className="space-y-0.5">
          <div className="flex h-8 touch:h-11 items-center justify-between pl-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              <FormattedMessage id="channelSidebarView.channels" defaultMessage="Channels" />
            </span>
            {addLabel ? (
              <Tooltip>
                <TooltipTrigger asChild>{addButton}</TooltipTrigger>
                <TooltipContent>{addLabel}</TooltipContent>
              </Tooltip>
            ) : (
              addButton
            )}
          </div>

          {channelsHeaderExtra}
          {children}
        </div>

        {postChannels}
        </>)}
      </div>
      </div>

      {footer && <div className="shrink-0 pt-3">{footer}</div>}
      <PaneResizeHandle pane="channel" />
    </aside>
  );
}

/** The header band: a plain row, or (with a menu) a button the full width of the panel. */
function HeaderRow({
  menu,
  className,
  children,
}: {
  menu?: ChannelSidebarViewProps["titleMenu"];
  className: string;
  children: ReactNode;
}) {
  if (!menu) return <div className={className}>{children}</div>;
  return (
    <button
      type="button"
      className={cn(
        className,
        "w-full gap-2 text-left outline-none transition-colors enabled:cursor-pointer enabled:hover:bg-foreground/[0.05] focus-visible:bg-foreground/[0.05]",
        menu.open && "bg-foreground/[0.05]",
      )}
      onClick={menu.onToggle}
      disabled={menu.disabled}
      aria-label={menu.label}
      aria-expanded={menu.open}
    >
      {children}
    </button>
  );
}
