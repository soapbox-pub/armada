import { Flag, UserCheck, UserX } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { ReportDialog } from "@/components/ReportDialog";
import { MemberActionConfirmDialog } from "@/components/MemberActionConfirmDialog";
import { useChatScope } from "@/hooks/useChatScope";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useMemberActions, useMemberRolePicker } from "@/hooks/useMemberActions";
import { useMuteToggle } from "@/hooks/useMuteList";
import { useIntl } from "@/i18n";
import { reportDestination } from "@/lib/report";

import type { MemberActionItem, MemberRolePicker } from "@/contexts/MemberActionsContext";

export interface UserModeration {
  /** Staff actions from the scope's provider, then block and report. Empty for oneself. */
  actions: MemberActionItem[];
  /** The scope's role checklist, when the viewer may change this member's roles. */
  rolePicker?: MemberRolePicker;
  /** Mount OUTSIDE any menu or popover: those unmount on select, the dialog must not. */
  dialogs: ReactNode;
}

/**
 * Everything the viewer may do to one person, for every surface that offers it
 * (member list, message menus, profile card, voice tiles), so they can't drift.
 * `report: false` where the surface reports content instead of the person.
 */
export function useUserModeration(
  pubkey: string | undefined,
  { report = true }: { report?: boolean } = {},
): UserModeration {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const staff = useMemberActions(pubkey);
  const rolePicker = useMemberRolePicker(pubkey);
  const mute = useMuteToggle(pubkey);
  const toggleMute = mute.toggle;
  const reportTo = reportDestination(useChatScope());
  const [reportOpen, setReportOpen] = useState(false);
  const [confirming, setConfirming] = useState<MemberActionItem | null>(null);
  const canReport = report && Boolean(pubkey && reportTo && user && pubkey !== user.pubkey);

  const actions = useMemo<MemberActionItem[]>(() => {
    // An action that asks first opens the confirm instead of running.
    const out = staff.map((a) => (a.confirm ? { ...a, onSelect: () => setConfirming(a) } : a));
    if (mute.canMute) {
      out.push({
        id: "mute",
        label: mute.muted
          ? intl.formatMessage({ id: "useUserModeration.unblock", defaultMessage: "Unblock person" })
          : intl.formatMessage({ id: "useUserModeration.block", defaultMessage: "Block person" }),
        icon: mute.muted ? UserCheck : UserX,
        // Unblocking restores someone, so it isn't styled destructive.
        destructive: !mute.muted,
        disabled: mute.pending,
        onSelect: () => void toggleMute(),
      });
    }
    if (canReport) {
      out.push({
        id: "report",
        label: intl.formatMessage({ id: "useUserModeration.report", defaultMessage: "Report person" }),
        icon: Flag,
        destructive: true,
        onSelect: () => setReportOpen(true),
      });
    }
    return out;
  }, [intl, staff, mute.canMute, mute.muted, mute.pending, toggleMute, canReport]);

  const confirm = confirming?.confirm;
  const dialogs = (
    <>
      {reportOpen && reportTo && pubkey && (
        <ReportDialog open={reportOpen} onOpenChange={setReportOpen} destination={reportTo} target={{ pubkey }} />
      )}
      {confirming && confirm && (
        <MemberActionConfirmDialog
          confirm={confirm}
          destructive={confirming.destructive}
          onConfirm={() => confirming.onSelect()}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  );

  return { actions, rolePicker, dialogs };
}
