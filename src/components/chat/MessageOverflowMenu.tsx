import { MoreHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { MessageMenuItems } from "@/components/chat/MessageMenuItems";
import { usePointerOpened } from "@/components/chat/usePointerOpened";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIntl } from "@/i18n";

import type { MessageActionItem } from "@/components/chat/messageActions";

/** The desktop toolbar's `⋯`: everything not worth a dedicated button. */
export function MessageOverflowMenu({ actions }: { actions: MessageActionItem[] }) {
  const pointerOpened = usePointerOpened();
  const intl = useIntl();
  if (actions.length === 0) return null;

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={intl.formatMessage({ id: "messageOverflowMenu.moreActions", defaultMessage: "More actions" })}
              {...pointerOpened.triggerProps}
              className="size-9 md:size-7 touch:size-11 touch:md:size-11 text-muted-foreground hover:text-primary"
            >
              <MoreHorizontal className="size-[18px] md:size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>
          {intl.formatMessage({ id: "messageOverflowMenu.moreActions", defaultMessage: "More actions" })}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-52" onCloseAutoFocus={pointerOpened.onCloseAutoFocus}>
        <MessageMenuItems actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
