import { KeyRound } from "lucide-react";
import { useContext, useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { openCommunityListFragments, useCommunityList } from "@/concord/hooks/useCommunityList";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { SettingsOverlayContext } from "@/lib/settingsOverlay";
import { cn } from "@/lib/utils";
import { common, defineMessages, FormattedMessage, useIntl } from "@/i18n";

const messages = defineMessages({
  lockedTitle: { id: "communityListLocked.title", defaultMessage: "Your communities couldn't be decrypted" },
  staleTitle: { id: "communityListLocked.staleTitle", defaultMessage: "Your communities may be out of date" },
});

/**
 * Why the rail is empty when the NIP-44 membership list can't be decrypted by
 * the signer: otherwise it reads as an account that never joined anything. And
 * when the signer said no while the copy saved here is on the rail, since the
 * list then stops retrying and this is the only way to ask again.
 */
export function CommunityListLocked() {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const list = useCommunityList();
  const settings = useContext(SettingsOverlayContext);
  const [opening, setOpening] = useState(false);
  const canDecrypt = Boolean(user?.signer?.nip44);
  // Without NIP-44 the list query never runs; a local plaintext copy still shows.
  const locked = user !== undefined && (canDecrypt
    ? list.data?.decryptFailed === true
    : list.data === undefined);
  const refused = list.data?.refused === true;
  // The held copy is on the rail, but every write refuses until the wire opens.
  const stale = user !== undefined && !locked && canDecrypt && (refused || list.data?.unreadable === true);
  // Decrypted but not a fragment: the signer isn't at fault and only a replacement helps.
  const malformed = stale && !refused && list.data?.malformed === true && (list.data.unopened?.length ?? 0) === 0;
  if (!locked && !stale) return null;

  // The signer is asked before any relay read, while the click is still fresh:
  // Din asks with a dialog only then, and otherwise with a notification or not at all.
  const retry = async () => {
    setOpening(true);
    try {
      if (await openCommunityListFragments(user, list.data?.unopened ?? [])) await list.refetch();
    } finally {
      setOpening(false);
    }
  };
  const trying = opening || list.isFetching;
  const title = stale ? messages.staleTitle : messages.lockedTitle;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="secondary"
          size="icon"
          aria-label={intl.formatMessage(title)}
          className={cn("size-12 shrink-0 clip-corner-lg", stale ? "text-warning" : "text-destructive")}
        >
          <KeyRound className="size-5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="space-y-3 text-sm">
        <p className="font-medium">
          <FormattedMessage {...title} />
        </p>
        <p className="text-muted-foreground">
          {malformed
            ? <FormattedMessage
              id="communityListLocked.malformedBody"
              defaultMessage="Your community list on your relays is damaged or in a format Armada can't read, so you're seeing the copy saved on this device, and changes to your communities, including new keys, can't be saved. You can replace it with this device's communities in Settings."
            />
            : stale && refused
            ? <FormattedMessage
              id="communityListLocked.staleBody"
              defaultMessage="Your signer didn't decrypt your community list, so you're seeing the copy saved on this device. Allow decryption, then try again."
            />
            : stale
            ? <FormattedMessage
              id="communityListLocked.unreadableBody"
              defaultMessage="Your signer couldn't decrypt your community list, so you're seeing the copy saved on this device, and changes to your communities, including new keys, can't be saved. Check that your signer is on this account and allows decryption, then try again."
            />
            : canDecrypt
              ? <FormattedMessage
                id="communityListLocked.decryptFailed"
                defaultMessage="Your list of encrypted communities was found, but your signer didn't decrypt it. Check that it's connected and allows decryption, then try again."
              />
              : <FormattedMessage
                id="communityListLocked.noNip44"
                defaultMessage="Your signer can't decrypt (NIP-44), so encrypted communities can't be shown or joined. Sign in with a signer that supports it to use them."
              />}
        </p>
        {malformed ? (
          <Button variant="secondary" size="sm" onClick={() => settings.show("sync")}>
            <FormattedMessage {...common.settings} />
          </Button>
        ) : canDecrypt && (
          <Button
            variant="secondary"
            size="sm"
            disabled={trying}
            onClick={() => void retry()}
          >
            {trying
              ? <FormattedMessage id="communityListLocked.trying" defaultMessage="Trying…" />
              : <FormattedMessage {...common.tryAgain} />}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
