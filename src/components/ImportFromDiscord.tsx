import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { bridgePortalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { FormattedMessage, useIntl } from "@/i18n";
import { SettingsGroup, SettingsRow } from "@/components/settings/SettingsSection";

/**
 * Entry points into the Discord bridge portal (`armada-discord-bridge`), a
 * separate service holding the OAuth app and bot token. Every export renders
 * `null` when `BRIDGE_PORTAL_URL` is unset.
 */

/** Discord wordmark; lucide dropped brand icons. */
export function DiscordMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
    </svg>
  );
}

/** Opens the import wizard; signed-out visitors go to the welcome page first (it signs events). */
export function ImportFromDiscordButton({
  className,
  size,
  onOpen,
}: {
  className?: string;
  size?: "sm" | "lg";
  /** Lets a host dialog dismiss itself so it doesn't show a second close button over the wizard. */
  onOpen?: () => void;
}) {
  const { user } = useCurrentUser();
  const navigate = useNavigate();
  const configured = Boolean(bridgePortalUrl("/import"));

  if (!configured) return null;

  return (
    <Button
      type="button"
      size={size}
      className={cn(
        "w-full clip-corner-lg border-0 bg-[#5865F2] text-white hover:bg-[#4752C4]",
        className,
      )}
      onClick={() => {
        // The wizard is owned by the route, so unmounting this dialog can't take it down.
        navigate(user ? "/import/discord" : "/");
        onOpen?.();
      }}
    >
      <DiscordMark className="size-4 shrink-0" />
      <FormattedMessage id="importFromDiscord.button" defaultMessage="Import a Discord server" />
    </Button>
  );
}

/** Community settings bridge section. States up front that bridged channels are plaintext on Discord. */
export function DiscordBridgeSection({ canManage }: { canManage: boolean }) {
  const intl = useIntl();
  const href = bridgePortalUrl("/");
  if (!href || !canManage) return null;

  return (
    <SettingsGroup
      title={intl.formatMessage({ id: "importFromDiscord.bridgeTitle", defaultMessage: "Discord bridge" })}
      footer={
        <FormattedMessage
          id="importFromDiscord.bridgeWarning"
          defaultMessage="A bridged channel leaves end-to-end encryption: everything posted in it is readable in plaintext on Discord's servers. Unbridged channels are unaffected."
        />
      }
    >
      <SettingsRow
        icon={DiscordMark}
        tone="accent2"
        label={intl.formatMessage({ id: "importFromDiscord.openPortal", defaultMessage: "Open bridge portal" })}
        description={intl.formatMessage({
          id: "importFromDiscord.bridgeDescription",
          defaultMessage: "Mirror a channel to a Discord server, or import one into Armada. Set up and managed in the bridge portal with your Discord account.",
        })}
        href={href}
        chevron
      />
    </SettingsGroup>
  );
}
