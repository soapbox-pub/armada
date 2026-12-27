import { Lock, LockOpen, MoreHorizontal, Pencil, SquareArrowOutUpRight, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

/** What can be done to a post. An action left out isn't the reader's to take. */
export function ForumPostMenu({ threads = false, locked = false, onOpen, onLock, onEdit, onDelete, className }: {
  threads?: boolean;
  locked?: boolean;
  onOpen?: () => void;
  onLock?: (locked: boolean) => void;
  onEdit?: () => void;
  onDelete?: () => void;
  className?: string;
}) {
  const intl = useIntl();
  const label = threads
    ? intl.formatMessage({ id: "forumFeed.threadActions", defaultMessage: "Thread actions" })
    : intl.formatMessage({ id: "forumFeed.postActions", defaultMessage: "Post actions" });
  return (
    <DropdownMenu touchSheet>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          title={label}
          className={cn("size-8 touch:size-11 text-muted-foreground hover:text-foreground", className)}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {onOpen && (
          <DropdownMenuItem onSelect={onOpen}>
            <SquareArrowOutUpRight className="size-4" />
            {threads
              ? <FormattedMessage id="forumFeed.openThread" defaultMessage="Open thread" />
              : <FormattedMessage id="forumFeed.openPost" defaultMessage="Open post" />}
          </DropdownMenuItem>
        )}
        {onEdit && (
          <DropdownMenuItem onSelect={onEdit}>
            <Pencil className="size-4" />
            <FormattedMessage id="postEditDialog.title" defaultMessage="Edit title and tags" />
          </DropdownMenuItem>
        )}
        {onLock && (
          <DropdownMenuItem onSelect={() => onLock(!locked)}>
            {locked ? <LockOpen className="size-4" /> : <Lock className="size-4" />}
            {locked
              ? <FormattedMessage id="forumPostMenu.unlock" defaultMessage="Unlock post" />
              : <FormattedMessage id="forumPostMenu.lock" defaultMessage="Lock post" />}
          </DropdownMenuItem>
        )}
        {onDelete && (
          <>
            {(onOpen || onEdit || onLock) && <DropdownMenuSeparator />}
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onDelete}>
              <Trash2 className="size-4" />
              {threads
                ? <FormattedMessage id="forumFeed.deleteThread" defaultMessage="Delete thread" />
                : <FormattedMessage id="forumFeed.deletePost" defaultMessage="Delete post" />}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
