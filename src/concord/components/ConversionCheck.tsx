import { Hash, Layers, Loader2, Lock, ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { SettingsGroup, SettingsRow } from "@/components/settings/SettingsSection";
import { Button } from "@/components/ui/button";
import { WriteProgress } from "@/concord/components/WriteProgress";
import { useRankedRoles } from "@/concord/hooks/useRankedRoles";
import type { ConversionIssue } from "@/concord/lib/rankedWrites";
import { isAuthorized, Permissions } from "@/concord/lib/roles";
import type { Community } from "@/concord/lib/types";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t, useIntl } from "@/i18n";

/**
 * Manage community's check of a switch to ranked roles (`checkConversion`): staff who
 * manage channels see whether it finished, which channels it left as before, and can
 * finish it from any device.
 */
export function ConversionCheck({ community }: { community: Community }) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const { folded, conversionIssues, activationLeft, finishSwitch, isFinishing, published, planned } = useRankedRoles(community);
  const [error, setError] = useState<string | null>(null);

  if (!folded?.rankedRoster || !user) return null;
  const manager = user.pubkey === folded.ownerHex || isAuthorized(folded.roster, user.pubkey, folded.ownerHex, Permissions.MANAGE_CHANNELS);
  if (!manager) return null;

  const fixable = conversionIssues.filter((i) => i.fixable);
  const unreachable = conversionIssues.length - fixable.length;
  const unfinished = activationLeft > 0 || conversionIssues.length > 0;
  const title = intl.formatMessage({ id: "conversionCheck.title", defaultMessage: "Switch to ranked roles" });

  if (!unfinished) {
    return (
      <SettingsGroup title={title}>
        <SettingsRow
          icon={ShieldCheck}
          tone="success"
          label={intl.formatMessage({ id: "conversionCheck.checked", defaultMessage: "Channels and categories" })}
          value={intl.formatMessage({ id: "conversionCheck.clear", defaultMessage: "No problems found" })}
        />
      </SettingsGroup>
    );
  }

  const finish = () => {
    setError(null);
    finishSwitch().then(
      () => toast({ title: t({ id: "rankedRolesView.switchFinished", defaultMessage: "Switch to ranked roles finished" }) }),
      (e: unknown) => setError(e instanceof Error ? e.message : t({ id: "rankedRolesView.finishFailed", defaultMessage: "Couldn't finish the switch. Try again." })),
    );
  };

  return (
    <SettingsGroup
      title={title}
      footer={unreachable > 0
        ? intl.formatMessage(
          { id: "conversionCheck.unreachable", defaultMessage: "{count, plural, one {# private channel needs someone who holds its key to finish it.} other {# private channels need someone who holds their keys to finish them.}}" },
          { count: unreachable },
        )
        : undefined}
    >
      <SettingsRow className="flex flex-col gap-3">
        <div className="flex items-start gap-2 text-sm text-warning">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <p>
            <FormattedMessage
              id="conversionCheck.unfinished"
              defaultMessage="The switch didn't finish. Members see the community on ranked roles, but the channels below are still laid out the old way, so they show up outside their categories or out of order."
            />
          </p>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {(fixable.length > 0 || activationLeft > 0) && (
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <Button type="button" size="sm" className="clip-corner-lg touch:h-11 sm:self-start" disabled={isFinishing} onClick={finish}>
              {isFinishing ? <Loader2 className="size-4 animate-spin" /> : <Layers className="size-4" />}
              <FormattedMessage id="rankedRolesView.finishSwitchNow" defaultMessage="Finish now" />
            </Button>
            {isFinishing && <WriteProgress published={published} planned={planned} className="sm:basis-full" />}
          </div>
        )}
      </SettingsRow>
      {conversionIssues.map((issue) => (
        <IssueRow key={issue.channelIdHex} issue={issue} />
      ))}
    </SettingsGroup>
  );
}

function IssueRow({ issue }: { issue: ConversionIssue }) {
  const intl = useIntl();
  const problems = [
    issue.unplaced && intl.formatMessage({ id: "conversionCheck.unplaced", defaultMessage: "Category and order not carried over" }),
    issue.unsealed && intl.formatMessage({ id: "conversionCheck.unsealed", defaultMessage: "Details not sealed to its key" }),
    !issue.fixable && intl.formatMessage({ id: "conversionCheck.noKey", defaultMessage: "Its key isn't on this device" }),
  ].filter((p): p is string => typeof p === "string");
  return (
    <SettingsRow
      icon={issue.unsealed ? Lock : Hash}
      tone="warning"
      label={issue.name}
      description={problems.join(" · ")}
    />
  );
}
