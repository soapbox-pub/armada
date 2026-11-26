import { Loader2, Tags } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChromeDialogContent, Dialog } from "@/components/ui/dialog";
import { planBulkGrant, type CommunityRoles, type Role } from "@/concord/lib/roles";
import { common, FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

export interface GrantRolesFailure {
  member: string;
  message: string;
}

interface GrantRolesDialogProps {
  /** The selected members; null closes the dialog. */
  members: string[] | null;
  roles: Role[];
  roster: CommunityRoles;
  me: string;
  ownerHex: string | undefined;
  channelName: (channelId: string) => string | undefined;
  onClose: () => void;
  /** Grants `roleIds` to each member in turn, resolving with the ones that didn't land. */
  onConfirm: (
    members: string[],
    roleIds: string[],
    onProgress: (done: number, total: number) => void,
  ) => Promise<GrantRolesFailure[]>;
}

const roleTint = (color: number) => `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;

/** Gives the picked Roles to several members, one Grant each, so partial success is shown and only failures are retried. */
export function GrantRolesDialog({ members, roles, roster, me, ownerHex, channelName, onClose, onConfirm }: GrantRolesDialogProps) {
  const intl = useIntl();
  const [picked, setPicked] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failures, setFailures] = useState<GrantRolesFailure[]>([]);
  const busy = progress !== null;

  useEffect(() => {
    setPicked([]);
    setProgress(null);
    setFailures([]);
  }, [members]);

  const plan = planBulkGrant(roster, me, ownerHex, members ?? [], picked);
  const batch = failures.length > 0 ? failures.map((f) => f.member) : plan.targets;

  const toggle = (roleId: string, on: boolean) =>
    setPicked((p) => (on ? [...p, roleId] : p.filter((id) => id !== roleId)));

  const run = async () => {
    if (batch.length === 0 || picked.length === 0) return;
    setFailures([]);
    setProgress({ done: 0, total: batch.length });
    const failed = await onConfirm(batch, picked, (done, total) => setProgress({ done, total }));
    setProgress(null);
    if (failed.length > 0) setFailures(failed);
    else onClose();
  };

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Dialog open={members !== null && members.length > 0} onOpenChange={(open) => !open && close()}>
      <ChromeDialogContent
        title={intl.formatMessage({ id: "grantRolesDialog.title", defaultMessage: "Give roles" })}
        className="sm:max-w-sm focus:outline-none"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-12 items-center justify-center clip-corner-lg bg-primary/15 text-primary">
            <Tags className="size-6" />
          </div>
          <h2 className="chrome-dialog-title font-mono font-bold lowercase tracking-tight text-foreground">
            <FormattedMessage
              id="grantRolesDialog.heading"
              defaultMessage="{count, plural, one {give roles to # member} other {give roles to # members}}"
              values={{ count: members?.length ?? 0 }}
            />
          </h2>
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="grantRolesDialog.description"
              defaultMessage="Pick the roles to add. Roles they already hold are kept."
            />
          </p>
        </div>

        <ul className="mt-5 max-h-64 space-y-1 overflow-y-auto">
          {roles.map((r) => {
            const scoped = r.scope.kind === "channel" ? channelName(r.scope.channelId) : undefined;
            return (
              <li key={r.roleId}>
                <label
                  className={cn(
                    "flex min-h-9 touch:min-h-11 cursor-pointer items-center gap-3 rounded-sm px-2 hover:bg-accent/40",
                    busy && "pointer-events-none opacity-60",
                  )}
                >
                  <Checkbox
                    checked={picked.includes(r.roleId)}
                    disabled={busy || failures.length > 0}
                    onCheckedChange={(on) => toggle(r.roleId, on === true)}
                  />
                  <span
                    className="min-w-0 flex-1 truncate text-sm"
                    style={r.color ? { color: roleTint(r.color) } : undefined}
                  >
                    {r.name}
                  </span>
                  {scoped && <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground"># {scoped}</span>}
                </label>
              </li>
            );
          })}
        </ul>

        {picked.length > 0 && failures.length === 0 && (plan.holding.length > 0 || plan.skipped.length > 0) && (
          <div className="mt-2 space-y-0.5 text-center text-xs text-muted-foreground">
            {plan.holding.length > 0 && (
              <p>
                <FormattedMessage
                  id="grantRolesDialog.holding"
                  defaultMessage="{count, plural, one {# selected member already has them.} other {# selected members already have them.}}"
                  values={{ count: plan.holding.length }}
                />
              </p>
            )}
            {plan.skipped.length > 0 && (
              <p>
                <FormattedMessage
                  id="grantRolesDialog.skipped"
                  defaultMessage="{count, plural, one {# selected member is skipped. You don't outrank them, or they're at the role limit.} other {# selected members are skipped. You don't outrank them, or they're at the role limit.}}"
                  values={{ count: plan.skipped.length }}
                />
              </p>
            )}
          </div>
        )}

        {busy && progress && (
          <p className="mt-4 flex items-center justify-center gap-2 text-sm" aria-live="polite">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
            <FormattedMessage
              id="grantRolesDialog.progress"
              defaultMessage="Updating {current} of {total}…"
              values={{ current: Math.min(progress.done + 1, progress.total), total: progress.total }}
            />
          </p>
        )}

        {failures.length > 0 && (
          <div className="mt-4 space-y-1 text-sm">
            <p className="text-destructive">
              <FormattedMessage
                id="grantRolesDialog.failures"
                defaultMessage="{count, plural, one {# member's roles didn't change:} other {# members' roles didn't change:}}"
                values={{ count: failures.length }}
              />
            </p>
            <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-muted-foreground">
              {[...new Set(failures.map((f) => f.message))].map((m) => (
                <li key={m} className="truncate">{m}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-6 flex items-center gap-2">
          <Button type="button" variant="ghost" className="flex-1 clip-corner-lg" onClick={close} disabled={busy}>
            {failures.length > 0 ? <FormattedMessage {...common.close} /> : <FormattedMessage {...common.cancel} />}
          </Button>
          <Button
            type="button"
            className="flex-1 clip-corner-lg"
            onClick={() => void run()}
            disabled={busy || picked.length === 0 || batch.length === 0}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Tags className="size-4" />}
            {failures.length > 0 ? (
              <FormattedMessage id="grantRolesDialog.retryFailed" defaultMessage="Retry failed" />
            ) : (
              <FormattedMessage
                id="grantRolesDialog.apply"
                defaultMessage="{count, plural, =0 {Give roles} one {Give to # member} other {Give to # members}}"
                values={{ count: picked.length === 0 ? 0 : batch.length }}
              />
            )}
          </Button>
        </div>
      </ChromeDialogContent>
    </Dialog>
  );
}
