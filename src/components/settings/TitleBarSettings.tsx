import { useEffect, useState } from "react";

import { SettingsRow } from "@/components/settings/SettingsSection";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { FormattedMessage, useIntl } from "@/i18n";
import {
  getDesktopTitleBarMode,
  relaunchDesktop,
  setDesktopTitleBarMode,
  type DesktopTitleBarMode,
} from "@/lib/desktop";

/** Armada's title bar or the system's (electron/titleBar.js). Hides on shells without the choice. */
export function TitleBarSettings() {
  const intl = useIntl();
  const [state, setState] = useState<DesktopTitleBarMode | null>(null);

  useEffect(() => {
    let active = true;
    void getDesktopTitleBarMode().then((s) => {
      if (active) setState(s);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!state?.available) return null;

  return (
    <SettingsRow
      label={intl.formatMessage({ id: "titleBarSettings.label", defaultMessage: "Themed title bar" })}
      description={
        state.restartRequired
          ? intl.formatMessage({ id: "titleBarSettings.restart", defaultMessage: "Takes effect when Armada restarts." })
          : intl.formatMessage({
            id: "titleBarSettings.description",
            defaultMessage: "Draws the window's title bar in your theme. Turn off to use your system's title bar.",
          })
      }
    >
      <div className="flex items-center gap-2">
        {state.restartRequired && (
          <Button variant="secondary" size="sm" className="touch:h-11" onClick={relaunchDesktop}>
            <FormattedMessage id="titleBarSettings.restartNow" defaultMessage="Restart" />
          </Button>
        )}
        <Switch
          checked={state.custom}
          onCheckedChange={(on) => {
            setState((prev) => (prev ? { ...prev, custom: on, restartRequired: !prev.restartRequired } : prev));
            void setDesktopTitleBarMode(on).then((s) => s && setState(s));
          }}
        />
      </div>
    </SettingsRow>
  );
}
