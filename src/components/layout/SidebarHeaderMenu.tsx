import { CollapsibleContent, LazyCollapsible } from "@/components/ui/collapsible";
import { MENU_BUTTON, MENU_DESTRUCTIVE, MENU_SEPARATOR } from "@/components/ui/menu-styles";
import { cn } from "@/lib/utils";

import type { ButtonHTMLAttributes, ReactNode } from "react";

/**
 * The menu a sidebar's title opens (a community's or a NIP-29 server's): unfolds in
 * place under the header, pushing the list down, with the rows of every other menu.
 */
export function SidebarHeaderMenu({
  open,
  onOpenChange,
  underBanner,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The sidebar has a banner: on desktop it sits between the title row and this menu. */
  underBanner?: boolean;
  children: ReactNode;
}) {
  return (
    <LazyCollapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleContent className="overflow-hidden data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up">
        {/* No box of its own: the open header row's tint carries on down the panel's full
            width, so the menu reads as the header unfolding. */}
        <div className={cn("bg-foreground/[0.05] px-2 pb-2", underBanner && "sidebar:pt-2")}>{children}</div>
      </CollapsibleContent>
    </LazyCollapsible>
  );
}

export function SidebarMenuItem({
  icon,
  destructive,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: ReactNode; destructive?: boolean }) {
  return (
    <button type="button" className={cn(MENU_BUTTON, destructive && MENU_DESTRUCTIVE, className)} {...props}>
      {icon}
      {children}
    </button>
  );
}

export function SidebarMenuSeparator() {
  return <div role="separator" className={MENU_SEPARATOR} />;
}
