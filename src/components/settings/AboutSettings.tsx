import { BookOpen, Download, FileText, LifeBuoy, Mail, ScrollText, Shield } from "lucide-react";
import { useContext } from "react";

import { ArmadaMark } from "@/components/brand/ArmadaCrest";
import { SettingsGroup, SettingsRow } from "@/components/settings/SettingsSection";
import { SettingsSearchingContext } from "@/components/settings/settingsNav";
import { FormattedMessage, useIntl } from "@/i18n";
import { appVersionLabel } from "@/lib/appVersion";
import { DOCS_URL, SUPPORT_EMAIL } from "@/lib/platform";

/** Settings › Help & support. */
export function SupportSettings() {
  const intl = useIntl();
  return (
    <SettingsGroup id="support">
      <SettingsRow
        icon={LifeBuoy}
        tone="success"
        label={intl.formatMessage({ id: "aboutSettings.helpSafety", defaultMessage: "Help & safety" })}
        description={intl.formatMessage({ id: "aboutSettings.helpSafetyDescription", defaultMessage: "Blocking, hiding, muted words, reporting and getting help." })}
        to="/support"
      />
      <SettingsRow
        icon={BookOpen}
        tone="primary"
        label={intl.formatMessage({ id: "aboutSettings.docs", defaultMessage: "Documentation" })}
        description={intl.formatMessage({ id: "aboutSettings.docsDescription", defaultMessage: "How Armada works, and how to host it yourself." })}
        href={DOCS_URL}
        chevron
      />
      <SettingsRow
        icon={Mail}
        tone="accent2"
        label={intl.formatMessage({ id: "aboutSettings.contactSupport", defaultMessage: "Contact support" })}
        description={intl.formatMessage({ id: "aboutSettings.contactSupportDescription", defaultMessage: "Report inappropriate activity or ask for help at {email}." }, { email: SUPPORT_EMAIL })}
        href={`mailto:${SUPPORT_EMAIL}`}
        chevron
      />
    </SettingsGroup>
  );
}

/** Settings › About Armada: version, release notes, downloads and the legal pages. */
export function AboutSettings() {
  const intl = useIntl();
  const searching = useContext(SettingsSearchingContext);
  return (
    <>
      {!searching && (
        <div className="flex flex-col items-center gap-2 pt-2 pb-1 text-center">
          {/* The app icon: the mark on the brand background, with the icon's rounded corners. */}
          <span className="flex size-16 items-center justify-center rounded-[1.1rem] bg-[#100b15]">
            <ArmadaMark className="size-11" />
          </span>
          <div className="font-mono text-lg font-bold lowercase tracking-tight">armada</div>
          <div className="text-xs text-muted-foreground">
            <FormattedMessage id="aboutSettings.tagline" defaultMessage="Encrypted communities on Nostr." />
          </div>
        </div>
      )}

      <SettingsGroup id="about">
        <SettingsRow label={intl.formatMessage({ id: "aboutSettings.version", defaultMessage: "Version" })} value={<span className="tabular-nums">{appVersionLabel()}</span>} />
        <SettingsRow icon={ScrollText} tone="primary" label={intl.formatMessage({ id: "aboutSettings.whatsNew", defaultMessage: "What's new" })} to="/changelog" />
        <SettingsRow icon={Download} tone="accent2" label={intl.formatMessage({ id: "aboutSettings.getTheApps", defaultMessage: "Get the apps" })} to="/downloads" />
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow icon={FileText} tone="muted" label={intl.formatMessage({ id: "aboutSettings.terms", defaultMessage: "Terms of service" })} to="/terms" />
        <SettingsRow icon={Shield} tone="muted" label={intl.formatMessage({ id: "aboutSettings.privacyPolicy", defaultMessage: "Privacy policy" })} to="/privacy" />
      </SettingsGroup>
    </>
  );
}
