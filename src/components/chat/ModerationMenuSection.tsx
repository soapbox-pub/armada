import { ChevronDown, Crown, Shield, type LucideIcon } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";

import { useIsTouch } from "@/hooks/useIsMobile";
import { useMenuSheet } from "@/hooks/useMenuSheet";
import { cn } from "@/lib/utils";
import { useIntl } from "@/i18n";

import type { MemberActionItem } from "@/contexts/MemberActionsContext";

export interface ModerationMenuParts {
  Item: ComponentType<{ className?: string; disabled?: boolean; onSelect?: (e: Event) => void; children?: ReactNode }>;
  Sub: ComponentType<{ children?: ReactNode }>;
  SubTrigger: ComponentType<{ className?: string; children?: ReactNode }>;
  SubContent: ComponentType<{ className?: string; children?: ReactNode }>;
  /** Drawn between the Rank and Moderation sections, when both show. */
  Separator?: ComponentType<{ className?: string }>;
}

/** Splits promotions/demotions from everything else, keeping each side's order. */
export function splitRankActions<T extends { section?: "rank" }>(actions: T[]): { rank: T[]; rest: T[] } {
  const rank: T[] = [];
  const rest: T[] = [];
  for (const a of actions) (a.section === "rank" ? rank : rest).push(a);
  return { rank, rest };
}

/**
 * Hide/block/report/delete/kick/ban, one deliberate step away from the everyday
 * items so a slip can't land on them: a submenu with a pointer, an inline
 * expander on touch (a side-opening submenu has no room on a phone).
 */
export function ModerationMenuSection({
  parts: { Item, Sub, SubTrigger, SubContent },
  label: labelProp,
  icon: Icon = Shield,
  children,
}: {
  parts: ModerationMenuParts;
  label?: string;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  const intl = useIntl();
  const label = labelProp ?? intl.formatMessage({ id: "moderationMenuSection.moderation", defaultMessage: "Moderation" });
  const isTouch = useIsTouch();
  const inSheet = useMenuSheet() !== null;
  const [open, setOpen] = useState(false);

  if (!isTouch) {
    return (
      <Sub>
        <SubTrigger>
          <Icon className="size-4" />
          {label}
        </SubTrigger>
        <SubContent className="w-56">{children}</SubContent>
      </Sub>
    );
  }

  return (
    <>
      <Item
        onSelect={(e) => {
          // Expanding is not a choice: keep the menu open.
          e.preventDefault();
          setOpen((o) => !o);
        }}
      >
        <Icon className="size-4" />
        {label}
        <ChevronDown
          className={cn(
            "ml-auto transition-transform",
            inSheet ? "size-5 text-muted-foreground" : "size-4",
            open && "rotate-180",
          )}
        />
      </Item>
      {open && <div className={cn("border-l border-chrome pl-1", inSheet ? "ml-8" : "ml-3")}>{children}</div>}
    </>
  );
}

/** Promotions/demotions in a "Rank" section, then the sanctions in "Moderation". */
export function RankAndModerationSections<T extends { id: string; section?: "rank" }>({
  parts,
  actions,
  renderItem,
}: {
  parts: ModerationMenuParts;
  actions: T[];
  renderItem: (action: T) => ReactNode;
}) {
  const intl = useIntl();
  const { rank, rest } = splitRankActions(actions);
  const { Separator } = parts;
  return (
    <>
      {rank.length > 0 && (
        <ModerationMenuSection
          parts={parts}
          icon={Crown}
          label={intl.formatMessage({ id: "moderationMenuSection.rank", defaultMessage: "Rank" })}
        >
          {rank.map(renderItem)}
        </ModerationMenuSection>
      )}
      {rank.length > 0 && rest.length > 0 && Separator && <Separator />}
      {rest.length > 0 && <ModerationMenuSection parts={parts}>{rest.map(renderItem)}</ModerationMenuSection>}
    </>
  );
}

/** A person's {@link useUserModeration} actions, as Rank and Moderation sections of a Radix menu. */
export function UserModerationMenuSection({
  parts,
  actions,
  onBeforeSelect,
}: {
  parts: ModerationMenuParts;
  actions: MemberActionItem[];
  /** E.g. close a surrounding popover that the action would unmount. */
  onBeforeSelect?: () => void;
}) {
  if (actions.length === 0) return null;
  const { Item } = parts;
  return (
    <RankAndModerationSections
      parts={parts}
      actions={actions}
      renderItem={(action) => (
        <Item
          key={action.id}
          disabled={action.disabled}
          className={action.destructive ? "text-destructive focus:text-destructive" : undefined}
          onSelect={() => {
            onBeforeSelect?.();
            action.onSelect();
          }}
        >
          <action.icon className="size-4" />
          {action.label}
        </Item>
      )}
    />
  );
}
