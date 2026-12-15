import { useState } from "react";

import { SettingsRow } from "@/components/settings/SettingsSection";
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
import { Button } from "@/components/ui/button";
import { useCommunityList, useReplaceUnreadableCommunityList } from "@/concord/hooks/useCommunityList";
import { liveEntries } from "@/concord/lib/communityList";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { toast } from "@/hooks/useToast";
import { common, FormattedMessage, t, useIntl } from "@/i18n";

/**
 * Settings › Sync: offered only while the saved community list won't decrypt (and
 * the signer didn't merely decline), to publish this device's copy over it.
 */
export function ReplaceCommunityListRow() {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const list = useCommunityList();
  const replace = useReplaceUnreadableCommunityList();
  const [confirming, setConfirming] = useState(false);

  const data = list.data;
  if (!user?.signer.nip44 || data?.unreadable !== true || data.refused) return null;
  const count = data.decryptFailed ? 0 : liveEntries(data.list).length;
  const malformed = data.malformed === true && (data.unopened?.length ?? 0) === 0;

  const run = () => {
    replace.mutateAsync().then((next) => {
      toast({
        title: t({ id: "replaceCommunityList.done", defaultMessage: "Community list replaced" }),
        description: t(
          { id: "replaceCommunityList.doneDescription", defaultMessage: "{count, plural, one {# community from this device is} other {# communities from this device are}} now your saved list." },
          { count: liveEntries(next).length },
        ),
      });
    }).catch((err) => {
      toast({
        title: t({ id: "replaceCommunityList.failed", defaultMessage: "Community list not replaced" }),
        description: err instanceof Error ? err.message : t({ id: "syncSettings.pleaseTryAgain", defaultMessage: "Please try again." }),
        variant: "destructive",
      });
    });
  };

  return (
    <>
      <SettingsRow
        stack
        label={malformed
          ? intl.formatMessage({ id: "replaceCommunityList.malformedLabel", defaultMessage: "Community list can't be read" })
          : intl.formatMessage({ id: "replaceCommunityList.label", defaultMessage: "Community list can't be decrypted" })}
        description={malformed
          ? intl.formatMessage(
            { id: "replaceCommunityList.malformedDescription", defaultMessage: "Your saved community list is damaged or in a format Armada can't read, so it can't be updated. You can replace it with the {count, plural, one {# community} other {# communities}} this device knows." },
            { count },
          )
          : intl.formatMessage(
            { id: "replaceCommunityList.description", defaultMessage: "Your saved community list couldn't be decrypted on this device, so it can't be updated. You can replace it with the {count, plural, one {# community} other {# communities}} this device knows." },
            { count },
          )}
      >
        <Button
          type="button"
          variant="destructive"
          className="h-10 w-full clip-corner-lg touch:h-11 sm:w-auto"
          disabled={count === 0 || replace.isPending}
          onClick={() => setConfirming(true)}
        >
          {replace.isPending
            ? <FormattedMessage id="replaceCommunityList.replacing" defaultMessage="Replacing…" />
            : <FormattedMessage id="replaceCommunityList.button" defaultMessage="Replace community list" />}
        </Button>
      </SettingsRow>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage id="replaceCommunityList.confirmTitle" defaultMessage="Replace your saved community list?" />
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  <FormattedMessage
                    id="replaceCommunityList.confirmBody"
                    defaultMessage="This publishes a new community list from the {count, plural, one {# community} other {# communities}} on this device, and it replaces the saved list on your relays and on every device you use."
                    values={{ count }}
                  />
                </p>
                <p>
                  <FormattedMessage
                    id="replaceCommunityList.confirmLoss"
                    defaultMessage="Communities that aren't on this device will drop off your synced list, along with their keys, and you'll need a new invite to rejoin them. The old list can't be recovered afterwards."
                  />
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <FormattedMessage {...common.cancel} />
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={run}
            >
              <FormattedMessage id="replaceCommunityList.confirm" defaultMessage="Replace list" />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
