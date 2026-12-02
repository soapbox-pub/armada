import { ChevronLeft } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { SettingsIcon, type SettingsTone } from "@/components/settings/SettingsSection";
import { AuditLogView } from "@/concord/components/AuditLogView";
import { BannedView } from "@/concord/components/BannedView";
import { InvitesView } from "@/concord/components/InvitesView";
import { MembersView } from "@/concord/components/MembersView";
import { ReportsView } from "@/concord/components/ReportsView";
import { RolesView } from "@/concord/components/RolesView";
import {
  COMMUNITY_SETTINGS_TABS,
  MODERATION_TABS,
  type CommunitySettingsTab,
  type ModerationAccess,
  type ModerationPane,
} from "@/concord/lib/moderationPanes";
import type { Community } from "@/concord/lib/types";
import { useMinWidth } from "@/hooks/useMinWidth";
import { FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";
import { FORM_PAGE } from "@/components/settings/formColumn";

/** The pane width from which the sections sit in a sidebar, as Settings does. */
const WIDE_PX = 860;

/** The sidebar's cards: the community itself, its people, and keeping it safe. */
const GROUPS: readonly ModerationPane[][] = [
  ["overview", "settings"],
  ["members", "roles", "invites"],
  ["safety", "reports", "audit"],
];

const TONES: Record<ModerationPane, SettingsTone> = {
  overview: "primary",
  settings: "muted",
  members: "accent2",
  roles: "accent2",
  invites: "accent2",
  safety: "destructive",
  reports: "warning",
  audit: "muted",
};

/**
 * The sections as a menu, styled as Settings' docked menu: cards of 48px rows with
 * their tiles on the icon column. In the community sidebar on desktop (`onBack`
 * returns to the channel list), and beside the open section on a wide pane.
 */
export function ModerationNav({
  pane,
  access,
  onSelect,
  onBack,
  settingsTab,
  onSettingsTab,
}: {
  /** The open section; absent on the phones' list page, where none is open. */
  pane?: ModerationPane;
  access: ModerationAccess;
  onSelect: (pane: ModerationPane) => void;
  onBack?: () => void;
  /** Settings' own sections, listed under it while it is open. */
  settingsTab?: CommunitySettingsTab;
  onSettingsTab?: (tab: CommunitySettingsTab) => void;
}) {
  const intl = useIntl();
  return (
    <nav
      aria-label={intl.formatMessage({ id: "concordPage.communityMenu.manage", defaultMessage: "Manage community" })}
      className="space-y-3"
    >
      {GROUPS.map((ids) => {
        const shown = ids.filter((p) => access[p]);
        if (shown.length === 0) return null;
        return (
          // Rows parted by gaps of the panel behind; corners follow the tiles in them.
          <div key={ids.join()} className="divided bg-secondary/45 clip-panel clip-panel-tiles overflow-hidden [--gap-color:var(--chrome)]">
            {shown.map((p) => {
              const subs = p === "settings" && pane === "settings" && settingsTab && onSettingsTab;
              return (
                // Direct children of `.divided`, so a row's fill paints under its gap, not over it.
                <Fragment key={p}>
                  <button
                    type="button"
                    onClick={() => onSelect(p)}
                    aria-current={p === pane && !subs ? "page" : undefined}
                    className={cn(
                      "gutter-tick flex h-12 w-full items-center gap-2 px-2 text-left transition-colors hover:bg-accent/40 active:bg-accent/60",
                      p === pane && !subs && "is-active bg-accent/50",
                    )}
                  >
                    <SettingsIcon icon={MODERATION_TABS[p].icon} tone={TONES[p]} />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">{MODERATION_TABS[p].label}</span>
                  </button>
                  {/* Sub-rows on the section names' text line; the open one carries the tick. */}
                  {subs && (
                    // Part of the Settings row above it: no gap between them.
                    <div className="pb-1 !bg-none">
                      {COMMUNITY_SETTINGS_TABS.map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => onSettingsTab(tab.id)}
                          aria-current={tab.id === settingsTab ? "page" : undefined}
                          className={cn(
                            "gutter-tick flex h-8 touch:h-11 w-full items-center pl-12 pr-2 text-left text-sm transition-colors hover:bg-accent/40",
                            tab.id === settingsTab ? "is-active bg-accent/50 text-foreground" : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <span className="truncate">{tab.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </Fragment>
              );
            })}
          </div>
        );
      })}
      {onBack && (
        // A way out, not a section: no card and no highlight, but on the sections' grid
        // (the chevron in the tile column, the label on their text line).
        <button
          type="button"
          onClick={onBack}
          className="flex h-8 touch:h-11 w-full items-center gap-2 px-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <span className="flex w-8 shrink-0 justify-center"><ChevronLeft className="size-4" /></span>
          <FormattedMessage id="chatHeader.back" defaultMessage="Back to channels" />
        </button>
      )}
    </nav>
  );
}

/**
 * Manage community, laid out as Settings is: on a wide pane a sidebar of sections
 * beside the open one, otherwise a strip of tabs over it. A section the viewer can't
 * open is stated, not swapped, so the URL doesn't lie. The page renders the sections
 * that need its own state (Overview, Settings, and Safety's approval gate and
 * suspicious activity) and passes them in.
 */
export function ModerationView({
  community,
  pane,
  access,
  memberPubkeys,
  canModerateMembers,
  canManageRoles,
  canBan,
  onSelect,
  overview,
  settings,
  safety,
  docked = false,
}: {
  community: Community;
  pane: ModerationPane;
  access: ModerationAccess;
  memberPubkeys: string[];
  canModerateMembers: boolean;
  canManageRoles: boolean;
  /** Safety's ban list is only for those who can ban; Manage roles opens Safety for approval alone. */
  canBan: boolean;
  onSelect: (pane: ModerationPane) => void;
  overview: ReactNode;
  settings: ReactNode;
  safety: ReactNode;
  /** The community sidebar shows the sections (desktop), so this shows neither menu nor tabs. */
  docked?: boolean;
}) {
  const [wideByWidth, attach] = useMinWidth(WIDE_PX);
  const wide = wideByWidth && !docked;

  const body = !access[pane] ? (
    <p className="px-1 text-sm text-muted-foreground">
      <FormattedMessage id="moderationView.noPermission" defaultMessage="You don't have permission to see this." />
    </p>
  ) : pane === "overview" ? (
    overview
  ) : pane === "settings" ? (
    settings
  ) : pane === "members" ? (
    <MembersView
      community={community}
      memberPubkeys={memberPubkeys}
      canModerate={canModerateMembers}
      canManageRoles={canManageRoles}
    />
  ) : pane === "roles" ? (
    <RolesView community={community} />
  ) : pane === "invites" ? (
    <InvitesView community={community} />
  ) : pane === "safety" ? (
    <>
      {safety}
      {canBan && <BannedView community={community} />}
    </>
  ) : pane === "reports" ? (
    <ReportsView community={community} />
  ) : (
    <AuditLogView community={community} />
  );

  const page = (
    // Docked, it meets the top bar's edges like Settings' pages; beside its own menu it sits
    // against it; alone it centers.
    <div className={cn(
      docked ? cn(FORM_PAGE, "space-y-6 pt-3 pb-12") : "space-y-6 px-4 pt-4 pb-12 sm:px-6",
      !wide && !docked && "mx-auto",
      !docked && (pane === "settings" ? "max-w-5xl" : "max-w-2xl"),
    )}>
      {/* Docked or narrow, the top bar names the section. */}
      {!docked && wide && (
        <h2 className={cn("font-semibold tracking-tight px-1", wide ? "pt-1 text-2xl" : "text-xl")}>
          {MODERATION_TABS[pane].label}
          {pane === "members" && <span className="ml-2 text-base font-normal text-muted-foreground">{memberPubkeys.length}</span>}
        </h2>
      )}
      {body}
    </div>
  );

  // The open section keeps one place in the tree whichever way it is laid out, so a
  // resize across the breakpoint doesn't remount it and lose what it holds.
  return (
    <div ref={attach} className="w-full">
      <div className={cn("mx-auto w-full", wide && "flex", wide && (pane === "settings" ? "max-w-7xl" : "max-w-5xl"))}>
        {/* Narrow: no strip of sections. A section is a page of its own, reached from the
            list of sections (the "manage" pane) and titled in the top bar. */}
        {!docked && wide && (
          <div className="sticky top-0 w-64 shrink-0 self-start pl-gutter pr-2 pt-4 pb-8">
            <ModerationNav pane={pane} access={access} onSelect={onSelect} />
          </div>
        )}
        <div key="page" className="min-w-0 flex-1">{page}</div>
      </div>
    </div>
  );
}
