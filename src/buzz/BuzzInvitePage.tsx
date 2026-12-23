import { Loader2, PartyPopper, ServerCrash } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { JoinButton } from "@/components/auth/JoinButton";
import { ServerRail } from "@/components/layout/ServerRail";
import { Button } from "@/components/ui/button";
import {
  buzzInviteFromRelay,
  claimBuzzInvite,
  fetchBuzzJoinPolicy,
  type BuzzJoinPolicy,
} from "@/buzz/invite";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { common, FormattedMessage, t } from "@/i18n";
import { toast } from "@/hooks/useToast";
import { useUpdateUserGroupList } from "@/hooks/useUserGroupList";
import { relayToHttpUrl, relayToRouteParam } from "@/lib/platform";

/**
 * Landing for a Buzz relay invite: `/invite/<code>?r=<relay-host>`. The claim
 * is an HTTP call against the relay; `?r=` names it since the code doesn't.
 */
export function BuzzInvitePage() {
  const { naddr: code } = useParams<{ naddr: string }>();
  const [params] = useSearchParams();
  const relayParam = params.get("r");
  const navigate = useNavigate();
  const { user } = useCurrentUser();
  const { mutateAsync: updateList } = useUpdateUserGroupList();

  const invite = useMemo(
    () => (code && relayParam ? buzzInviteFromRelay(code, relayParam) : undefined),
    [code, relayParam],
  );

  const [previewName, setPreviewName] = useState<string | null>(null);
  const [policy, setPolicy] = useState<BuzzJoinPolicy | null | undefined>(undefined);
  const [policyAccepted, setPolicyAccepted] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempted = useRef(false);

  useEffect(() => {
    if (!invite) return;
    let cancelled = false;
    fetch(relayToHttpUrl(invite.relayUrl), {
      headers: { Accept: "application/nostr+json" },
      signal: AbortSignal.timeout(8000),
    })
      .then((res): Promise<{ name?: string }> => (res.ok ? res.json() : Promise.resolve({})))
      .then((info) => !cancelled && setPreviewName(info.name ?? null))
      .catch(() => undefined);
    fetchBuzzJoinPolicy(invite.origin)
      .then((p) => !cancelled && setPolicy(p ?? null))
      .catch(() => !cancelled && setPolicy(null));
    return () => {
      cancelled = true;
    };
  }, [invite]);

  // Run only from a click: the link is a URL any page can send someone to, and a
  // claim signs as the user, joins the relay and publishes their server list.
  const claim = useMemo(
    () => async () => {
      if (!invite || !user || attempted.current) return;
      if (policy && !policyAccepted) {
        setError(t({ id: "buzzInvitePage.acceptTerms", defaultMessage: "Accept the server's terms to join." }));
        return;
      }
      if (policy?.ageAttestationRequired && !ageConfirmed) {
        setError(
          t({ id: "buzzInvitePage.ageRequired", defaultMessage: "This server requires an age confirmation to join." }),
        );
        return;
      }
      attempted.current = true;
      setClaiming(true);
      setError(null);
      try {
        await claimBuzzInvite(user.signer, invite, {
          policy: policy ?? undefined,
          ageConfirmed,
        });
        // Kind 10009 is the only store for added servers, so this write IS the add.
        // Awaited so a rejected publish fails the claim.
        await updateList({ type: "add-server", url: invite.relayUrl });
        toast({
          title: t({ id: "buzzInvitePage.joined", defaultMessage: "Joined" }),
          description: previewName || invite.host,
        });
        navigate(`/s/${relayToRouteParam(invite.relayUrl)}`, { replace: true });
      } catch (e) {
        attempted.current = false; // allow a retry
        setError(e instanceof Error ? e.message : t({ id: "buzzInvitePage.joinFailed", defaultMessage: "Couldn't join with that invite link." }));
      } finally {
        setClaiming(false);
      }
    },
    [invite, user, policy, policyAccepted, ageConfirmed, previewName, updateList, navigate],
  );

  return (
    <>
      <ServerRail />
      <main className="flex-1 min-w-0 flex flex-col items-center justify-center gap-4 p-8 text-center">
        {!invite ? (
          <>
            <ServerCrash className="size-12 text-muted-foreground" />
            <h1 className="text-2xl font-bold">
              <FormattedMessage id="buzzInvitePage.failedTitle" defaultMessage="Invite link didn’t work" />
            </h1>
            <p className="max-w-md text-muted-foreground">
              <FormattedMessage
                id="buzzInvitePage.malformed"
                defaultMessage="This invite link is malformed or from a newer client."
              />
            </p>
            <Button asChild>
              <Link to="/">
                <FormattedMessage id="buzzInvitePage.backToBase" defaultMessage="Back to base" />
              </Link>
            </Button>
          </>
        ) : error ? (
          <>
            <ServerCrash className="size-12 text-destructive" />
            <h1 className="text-2xl font-bold">
              <FormattedMessage id="buzzInvitePage.failedTitle" defaultMessage="Invite link didn’t work" />
            </h1>
            <p className="max-w-md text-muted-foreground">{error}</p>
            <Button onClick={() => void claim()} disabled={claiming || !user}>
              <FormattedMessage {...common.tryAgain} />
            </Button>
          </>
        ) : (
          <>
            <PartyPopper className="size-12 text-primary" />
            <h1 className="text-2xl font-bold">
              <FormattedMessage
                id="buzzInvitePage.invited"
                defaultMessage="You’re invited to {name}"
                values={{ name: previewName ? <span>{previewName}</span> : invite.host }}
              />
            </h1>
            {!user ? (
              <>
                <p className="max-w-md text-muted-foreground">
                  <FormattedMessage
                    id="buzzInvitePage.signIn"
                    defaultMessage="Create an account or sign in to accept the invite."
                  />
                </p>
                <JoinButton size="lg" className="h-12 w-full max-w-xs clip-corner-lg text-base font-medium" />
              </>
            ) : policy === undefined ? (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-5 animate-spin" />
                <FormattedMessage {...common.loading} />
              </p>
            ) : policy === null && claiming ? (
              <>
                <Loader2 className="size-6 animate-spin text-muted-foreground" />
                <p className="text-muted-foreground">
                  <FormattedMessage
                    id="buzzInvitePage.joining"
                    defaultMessage="Joining {name}…"
                    values={{ name: previewName || invite.host }}
                  />
                </p>
              </>
            ) : policy ? (
              <div className="w-full max-w-sm space-y-3 text-left">
                <label className="flex items-start gap-2 text-sm text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={policyAccepted}
                    onChange={(e) => setPolicyAccepted(e.target.checked)}
                  />
                  <span>
                    <FormattedMessage
                      id="buzzInvitePage.acceptPolicy"
                      defaultMessage="I accept this server’s {hasTerms, select, yes {<termsLink>Terms of Service</termsLink>} other {terms}}{hasPrivacy, select, yes { and <privacyLink>Privacy Policy</privacyLink>} other {}}."
                      values={{
                        hasTerms: policy.termsMarkdown ? "yes" : "no",
                        hasPrivacy: policy.privacyMarkdown ? "yes" : "no",
                        termsLink: (chunks) => (
                          <a
                            href={`${invite.origin}/api/join-policy/terms`}
                            target="_blank"
                            rel="noreferrer"
                            className="underline hover:text-foreground"
                          >
                            {chunks}
                          </a>
                        ),
                        privacyLink: (chunks) => (
                          <a
                            href={`${invite.origin}/api/join-policy/privacy`}
                            target="_blank"
                            rel="noreferrer"
                            className="underline hover:text-foreground"
                          >
                            {chunks}
                          </a>
                        ),
                      }}
                    />
                  </span>
                </label>
                {policy.ageAttestationRequired && (
                  <label className="flex items-start gap-2 text-sm text-muted-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={ageConfirmed}
                      onChange={(e) => setAgeConfirmed(e.target.checked)}
                    />
                    <span>
                      <FormattedMessage
                        id="buzzInvitePage.ageConfirm"
                        defaultMessage="I confirm I meet this server’s minimum age requirement."
                      />
                    </span>
                  </label>
                )}
                <Button
                  onClick={() => void claim()}
                  disabled={claiming || !policyAccepted || (policy.ageAttestationRequired && !ageConfirmed)}
                  className="w-full clip-corner-lg"
                >
                  {claiming ? (
                    <>
                      <Loader2 className="size-4 mr-2 animate-spin" />{" "}
                      <FormattedMessage id="buzzInvitePage.joiningButton" defaultMessage="Joining…" />
                    </>
                  ) : (
                    <FormattedMessage id="buzzInvitePage.join" defaultMessage="Join" />
                  )}
                </Button>
              </div>
            ) : (
              <Button
                size="lg"
                onClick={() => void claim()}
                className="h-12 w-full max-w-xs clip-corner-lg text-base font-medium"
              >
                <FormattedMessage id="buzzInvitePage.join" defaultMessage="Join" />
              </Button>
            )}
          </>
        )}
      </main>
    </>
  );
}

export default BuzzInvitePage;
