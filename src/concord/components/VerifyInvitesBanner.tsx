import { useQuery } from "@tanstack/react-query";
import { Loader2, ShieldAlert, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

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
import { openControlEditions } from "@/concord/lib/control";
import { controlSweepQuorum, controlSweepTruncated, subscribeSweepVerdicts, sweepVerdictRevision } from "@/concord/lib/planeSync";
import { rootVerdict } from "@/concord/lib/rootAuth";
import { planeRevision, queryPlane } from "@/concord/lib/rumorStore";
import type { Community } from "@/concord/lib/types";
import { verifyInvites } from "@/concord/lib/verifyInvites";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { toast } from "@/hooks/useToast";
import { common, FormattedMessage, useIntl } from "@/i18n";
import { bridgePortalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";

const dismissedKey = (communityIdHex: string) => `armada:verify-invites-dismissed:${communityIdHex}`;

function readDismissed(communityIdHex: string): boolean {
  try {
    return localStorage.getItem(dismissedKey(communityIdHex)) === "1";
  } catch {
    return false;
  }
}

/**
 * Whether the community's invites read as forged to a joining client for want
 * of the owner's signed details (CORD-05 §1), as the Discord bridge portal's
 * imports from before it asked owners for them do. Judged on the genesis plane
 * as stored once a sweep has read it whole, and asked of the owner alone: only
 * they can sign, through the portal that holds the plane's write key.
 */
function useOwesInviteAnchor(community: Community): boolean {
  const { user } = useCurrentUser();
  const verdicts = useSyncExternalStore(subscribeSweepVerdicts, sweepVerdictRevision);
  const asked = Boolean(user && user.pubkey === community.owner && community.rootEpoch === 0n && bridgePortalUrl("/"));
  const { data } = useQuery({
    queryKey: ["concord", "inviteAnchor", community.idHex, planeRevision(community.idHex), verdicts],
    enabled: asked,
    staleTime: Infinity,
    queryFn: async () => {
      const editions = openControlEditions(await queryPlane(community.idHex, "control"));
      return rootVerdict(editions, community, controlSweepQuorum(community) && !controlSweepTruncated(community));
    },
  });
  return asked && data === "forged";
}

/**
 * Sidebar prompt for the owner of a community whose invites can't be verified
 * (CORD-05 §1). Confirmed, the owner signs its details and the Discord bridge
 * portal publishes them. Dismissal is per device and community.
 */
export function VerifyInvitesBanner({ community }: { community: Community }) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const owes = useOwesInviteAnchor(community);
  const [dismissed, setDismissed] = useState(() => readDismissed(community.idHex));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  if (!user || !owes || dismissed || done) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(dismissedKey(community.idHex), "1");
    } catch {
      /* storage unavailable: dismiss for this session only */
    }
    setDismissed(true);
  };

  const sign = async () => {
    setBusy(true);
    try {
      await verifyInvites(community, user.signer);
      setDone(true);
      toast({
        title: intl.formatMessage({ id: "verifyInvitesBanner.done.title", defaultMessage: "Invites verified" }),
        description: intl.formatMessage({ id: "verifyInvitesBanner.done.description", defaultMessage: "People can join through this community's invites now." }),
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: intl.formatMessage({ id: "verifyInvitesBanner.failed.title", defaultMessage: "Couldn't verify invites" }),
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <>
      <div className={cn("flex w-full items-center gap-1 text-sm clip-corner-lg", "bg-warning/15 text-warning font-semibold")}>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={busy}
          className="flex flex-1 min-w-0 items-center gap-2 px-2 py-1.5 touch:py-3 text-left transition-colors hover:bg-warning/10 clip-corner-lg"
        >
          {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <ShieldAlert className="size-4 shrink-0" />}
          <span className="truncate flex-1 min-w-0">
            <FormattedMessage id="verifyInvitesBanner.label" defaultMessage="Verify invites" />
          </span>
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label={intl.formatMessage({ id: "verifyInvitesBanner.dismiss", defaultMessage: "Dismiss" })}
          className="flex shrink-0 items-center justify-center size-8 touch:size-11 transition-colors hover:bg-warning/10 clip-corner-lg"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <AlertDialog open={confirming} onOpenChange={(open) => !busy && setConfirming(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage id="verifyInvitesBanner.dialog.title" defaultMessage="Verify this community's invites?" />
            </AlertDialogTitle>
            <AlertDialogDescription>
              <FormattedMessage
                id="verifyInvitesBanner.dialog.description"
                defaultMessage="Apps that check an invite against its community's owner, Vector among them, won't let anyone join through this community's invites until you sign its details. Nothing else changes. The Discord bridge publishes your signature, so you may be asked to sign in to Discord."
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              <FormattedMessage {...common.cancel} />
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void sign();
              }}
            >
              {busy && <Loader2 className="animate-spin" />}
              <FormattedMessage id="verifyInvitesBanner.dialog.confirm" defaultMessage="Sign" />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
