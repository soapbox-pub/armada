import { ArrowDown, ArrowUp, ChevronDown, Folder, FolderMinus, KeyRound, Pencil, Trash2 } from "lucide-react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { MenuSheetTile } from "@/components/ui/menu-sheet";
import { FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

interface ChannelCategoryHeading2Props {
  name: string;
  collapsed: boolean;
  onToggle: () => void;
  /** Dot on the heading so collapsing never hides unread. */
  hasUnread?: boolean;
  /** Rename the category. Undefined without MANAGE_CHANNELS. */
  onRename?: () => void;
  onUngroup?: () => void;
  /** A vsk-13 Category's own actions (CORD-03 §4, CORD-04 §8); absent on the legacy Roster. */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onPermissions?: () => void;
  onDelete?: () => void;
  /** A drag is aimed inside this category. */
  highlight?: boolean;
  children?: React.ReactNode;
}

export function ChannelCategoryHeading({
  name,
  collapsed,
  onToggle,
  hasUnread,
  onRename,
  onUngroup,
  onMoveUp,
  onMoveDown,
  onPermissions,
  onDelete,
  highlight,
  children,
}: ChannelCategoryHeading2Props) {
  const intl = useIntl();
  const heading = (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      // A whole row (32px, touch 44px) so the rows under it stay on whole pixels; the label sits
      // low, next to its channels, and on their text column (chevron in the 16px icon slot).
      className={cn(
        "flex w-full h-8 touch:h-11 items-end gap-2 px-2 pb-1.5 touch:pb-3 text-left text-2xs font-semibold uppercase tracking-wider transition-colors",
        highlight ? "text-primary" : "text-muted-foreground/80 hover:text-foreground",
      )}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <ChevronDown aria-hidden className={cn("size-3 transition-transform", collapsed && "-rotate-90")} />
      </span>
      <span className="truncate">{name}</span>
      {collapsed && hasUnread && (
        <span className="ml-1 size-1.5 shrink-0 rounded-full bg-primary" aria-label={intl.formatMessage({ id: "channelCategoryHeading.unread", defaultMessage: "Unread" })} />
      )}
      {children}
    </button>
  );

  if (!onRename && !onUngroup && !onPermissions && !onDelete) return heading;
  return (
    <ContextMenu>
      {/* Radix handles both right-click and press-and-hold. */}
      <ContextMenuTrigger asChild>{heading}</ContextMenuTrigger>
      <ContextMenuContent
        className="min-w-52"
        sheetIdentity={{ lead: <MenuSheetTile><Folder /></MenuSheetTile>, title: name }}
      >
        {onRename && (
          <ContextMenuItem onSelect={onRename}>
            <Pencil className="size-4" />
            <FormattedMessage id="channelCategoryHeading.rename" defaultMessage="Rename category" />
          </ContextMenuItem>
        )}
        {onUngroup && (
          <ContextMenuItem onSelect={onUngroup}>
            <FolderMinus className="size-4" />
            <FormattedMessage id="channelCategoryHeading.ungroup" defaultMessage="Ungroup channels" />
          </ContextMenuItem>
        )}
        {onMoveUp && (
          <ContextMenuItem onSelect={onMoveUp}>
            <ArrowUp className="size-4" />
            <FormattedMessage id="channelCategoryHeading.moveUp" defaultMessage="Move up" />
          </ContextMenuItem>
        )}
        {onMoveDown && (
          <ContextMenuItem onSelect={onMoveDown}>
            <ArrowDown className="size-4" />
            <FormattedMessage id="channelCategoryHeading.moveDown" defaultMessage="Move down" />
          </ContextMenuItem>
        )}
        {onPermissions && (
          <ContextMenuItem onSelect={onPermissions}>
            <KeyRound className="size-4" />
            <FormattedMessage id="channelPermissions.title" defaultMessage="Permissions" />
          </ContextMenuItem>
        )}
        {onDelete && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onDelete} className="text-destructive focus:text-destructive">
              <Trash2 className="size-4" />
              <FormattedMessage id="channelCategoryHeading.delete" defaultMessage="Delete category" />
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
