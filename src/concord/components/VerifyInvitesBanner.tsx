import { useQuery } from "@tanstack/react-query";
import { Loader2, ShieldAlert, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { DiscordSignInCode } from "@/components/DiscordSignInCode";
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
import { openControlEditions, type FoldedControl } from "@/concord/lib/control";
import { controlSweepReadableQuorum, controlSweepTruncated, subscribeSweepVerdicts, sweepVerdictRevision } from "@/concord/lib/planeSync";
import { rootVerdict } from "@/concord/lib/rootAuth";
import { planeRevision, queryPlane } from "@/concord/lib/rumorStore";
import type { Community } from "@/concord/lib/types";
import { verifyInvites } from "@/concord/lib/verifyInvites";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { isSignInCancelled, useDiscordSignIn } from "@/hooks/useDiscordSignIn";
import { toast } from "@/hooks/useToast";
import { common, FormattedMessage, useIntl } from "@/i18n";
import { bridgePortalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";

const dismissedKey = (communityIdHex: string) => `armada:verify-invites-dismissed:${communityIdHex}`;
/** Signed this session: held until a sweep reads the new edition, so a remount doesn't ask again. */
const signedKey = (communityIdHex: string) => `armada:verify-invites-signed:${communityIdHex}`;

function readFlag(storage: () => Storage, key: string): boolean {
  try {
    return storage().getItem(key) === "1";
  } catch {
    return false;
  }
}

function setFlag(storage: () => Storage, key: string): void {
  try {
    storage().setItem(key, "1");
  } catch {
    /* storage unavailable: for this mount only */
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
  // The revision is every community's; this one's read decides, so it keys the query.
  useSyncExternalStore(subscribeSweepVerdicts, sweepVerdictRevision);
  const readWhole = controlSweepReadableQuorum(community) && !controlSweepTruncated(community);
  const asked = Boolean(user && user.pubkey === community.owner && community.rootEpoch === 0n && bridgePortalUrl("/"));
  const { data } = useQuery({
    queryKey: ["concord", "inviteAnchor", community.idHex, planeRevision(community.idHex), readWhole],
    enabled: asked,
    staleTime: Infinity,
    // The last verdict stands while the next is read: without it the prompt unmounted mid-sign.
    placeholderData: (previous) => previous,
    queryFn: async () => rootVerdict(openControlEditions(await queryPlane(community.idHex, "control")), community, readWhole),
  });
  return asked && data === "forged";
}

/**
 * Sidebar prompt for the owner of a community whose invites can't be verified
 * (CORD-05 §1). Confirmed, the owner signs its details and the Discord bridge
 * portal publishes them. Dismissal is per device and community.
 */
export function VerifyInvitesBanner({ community, folded }: { community: Community; folded: FoldedControl | undefined }) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const owes = useOwesInviteAnchor(community);
  const [dismissed, setDismissed] = useState(() => readFlag(() => localStorage, dismissedKey(community.idHex)));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { code, signIn, cancel } = useDiscordSignIn();
  const [done, setDone] = useState(() => readFlag(() => sessionStorage, signedKey(community.idHex)));
  // Never hidden while its dialog is open or signing.
  if (!user || ((!owes || dismissed || done) && !confirming && !busy)) return null;

  const dismiss = () => {
    setFlag(() => localStorage, dismissedKey(community.idHex));
    setDismissed(true);
  };

  const sign = async () => {
    setBusy(true);
    try {
      // The details the owner signs are the head their own client holds, unchanged.
      const head = folded?.heads.get(community.idHex);
      const edition = folded?.headEditions.get(community.idHex);
      if (!head || !edition) {
        throw new Error(intl.formatMessage({ id: "verifyInvitesBanner.notLoaded", defaultMessage: "This community's details haven't loaded yet. Try again in a moment." }));
      }
      await verifyInvites(community, { version: head.version, hash: head.hash, content: edition.content }, user.signer, signIn);
      setFlag(() => sessionStorage, signedKey(community.idHex));
      setDone(true);
      toast({
        title: intl.formatMessage({ id: "verifyInvitesBanner.done.title", defaultMessage: "Invites verified" }),
        description: intl.formatMessage({ id: "verifyInvitesBanner.done.description", defaultMessage: "People can join through this community's invites now." }),
      });
    } catch (e) {
      if (isSignInCancelled(e)) return;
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
      <AlertDialog open={confirming} onOpenChange={(open) => (code ? cancel() : !busy && setConfirming(open))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage id="verifyInvitesBanner.dialog.title" defaultMessage="Verify this community's invites?" />
            </AlertDialogTitle>
            <AlertDialogDescription>
              <FormattedMessage
                id="verifyInvitesBanner.dialog.description"
                defaultMessage="Apps that check an invite against its community's owner won't let anyone join through this community's invites until you sign its details. Nothing else changes. The Discord bridge publishes your signature, so you may be asked to sign in to Discord."
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          {code && <DiscordSignInCode code={code} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy && !code}>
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
