import { useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useAppContext } from "@/hooks/useAppContext";
import { useCall } from "@/hooks/useCall";
import { useStableCallback } from "@/hooks/useStableCallback";
import { common, FormattedMessage } from "@/i18n";

interface PendingSwitch {
  target: string;
  proceed: () => void;
}

/**
 * Asks before a voice join would leave the call the user is already in
 * (`AppConfig.confirmVoiceSwitch`). `guard(target, proceed)` runs `proceed`
 * straight away when there is no other call or the setting is off; the caller
 * renders `dialog` once. Call it only for a room other than the active one.
 */
export function useVoiceSwitchGuard(): {
  guard: (target: string, proceed: () => void) => void;
  dialog: ReactNode;
} {
  const { config, updateConfig } = useAppContext();
  const { activeCall } = useCall();
  const [pending, setPending] = useState<PendingSwitch | null>(null);
  const [dontAsk, setDontAsk] = useState(false);

  const guard = useStableCallback((target: string, proceed: () => void) => {
    if (!activeCall || !config.confirmVoiceSwitch) {
      proceed();
      return;
    }
    setDontAsk(false);
    setPending({ target, proceed });
  });

  const confirm = () => {
    const p = pending;
    setPending(null);
    if (dontAsk) updateConfig((current) => ({ ...current, confirmVoiceSwitch: false }));
    p?.proceed();
  };

  const current = activeCall?.concord?.channel.name;
  const dialog = (
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <FormattedMessage id="voiceSwitch.title" defaultMessage="Switch voice channels?" />
          </AlertDialogTitle>
          <AlertDialogDescription>
            {current
              ? (
                <FormattedMessage
                  id="voiceSwitch.descriptionNamed"
                  defaultMessage="You're already in #{current}. Joining #{target} will leave it."
                  values={{ current, target: pending?.target ?? "" }}
                />
              )
              : (
                <FormattedMessage
                  id="voiceSwitch.description"
                  defaultMessage="You're already in a call. Joining #{target} will leave it."
                  values={{ target: pending?.target ?? "" }}
                />
              )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox checked={dontAsk} onCheckedChange={(v) => setDontAsk(v === true)} />
          <FormattedMessage id="voiceSwitch.dontAsk" defaultMessage="Don't ask again" />
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <FormattedMessage {...common.cancel} />
          </AlertDialogCancel>
          <AlertDialogAction onClick={confirm}>
            <FormattedMessage id="voiceSwitch.confirm" defaultMessage="Switch" />
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { guard, dialog };
}
