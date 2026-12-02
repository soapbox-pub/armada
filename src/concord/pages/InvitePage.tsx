import { Ban, Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import { ServerRail } from "@/components/layout/ServerRail";
import { JoinButton } from "@/components/auth/JoinButton";
import { Button } from "@/components/ui/button";
import {
  BannedFromCommunityError,
  BlockedCommunityError,
  DissolvedCommunityError,
  bundleToEntry,
  useCommunityActions,
  type InvitePreview,
} from "@/concord/hooks/useCommunityActions";
import { CommunityBlocked } from "@/concord/components/CommunityBlocked";
import { INVITE_PREVIEW_PARAM } from "@/concord/lib/inviteDiscovery";
import { useCommunity, useIsPreviewOnly } from "@/concord/hooks/useCommunityList";
import { startCommunityPreview } from "@/concord/lib/communityPreview";
import { InviteDetail } from "@/concord/components/InviteDetail";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { toast } from "@/hooks/useToast";
import { InviteError, parseInviteRoute } from "@/concord/lib/invite";
import { FormattedMessage, t } from "@/i18n";

/** A user-facing reason for an invite failure; protocol-level InviteError text stays English. */
function inviteErrorText(e: unknown, fallback: string): string {
  if (e instanceof InviteError && e.code === "revoked") {
    return t({ id: "invitePage.error.revoked", defaultMessage: "this invite link has been revoked" });
  }
  if (e instanceof InviteError && e.code === "expired") {
    return t({ id: "invitePage.error.expired", defaultMessage: "this invite link has expired" });
  }
  return e instanceof Error ? e.message : fallback;
}

/**
 * Landing page for a Concord invite link — `/invite/<naddr>#<fragment>` (CORD-05).
 * The fragment (token + bootstrap relays) never reaches a server. Resolves the
 * bundle and shows the same consent surface as a Direct Invite
 * ({@link InviteDetail}); Accept is explicit.
 */
export function InvitePage() {
  const { naddr } = useParams<{ naddr: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useCurrentUser();
  const { preview, join, isJoining } = useCommunityActions();
  const [error, setError] = useState<string | null>(null);
  const [banned, setBanned] = useState(false);
  const [dissolved, setDissolved] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [resolved, setResolved] = useState<InvitePreview | null>(null);

  const fragment = (location.hash || window.location.hash).replace(/^#/, "").trim();
  const invite = naddr && fragment ? parseInviteRoute(naddr, fragment) : undefined;
  const previewRequested = new URLSearchParams(location.search).has(INVITE_PREVIEW_PARAM);
  const openPreview = () => navigate({ search: `?${INVITE_PREVIEW_PARAM}=1`, hash: location.hash });

  // A link to a community already held opens it: Accept would never re-key it.
  const held = useCommunity(resolved?.communityId);
  const previewOnly = useIsPreviewOnly(resolved?.communityId);
  const member = Boolean(held) && !previewOnly;
  useEffect(() => {
    if (resolved && member) navigate(`/c/${encodeURIComponent(resolved.communityId)}`, { replace: true });
  }, [resolved, member, navigate]);

  // A preview opens the community page itself on the bundle, held in memory only.
  // Replacing this entry keeps Back on the consent surface (or wherever came before).
  useEffect(() => {
    if (!resolved || member || !previewRequested || !invite) return;
    startCommunityPreview({
      entry: bundleToEntry(resolved.bundle),
      source: { kind: "link", invite, bundle: resolved.bundle },
    });
    navigate(`/c/${encodeURIComponent(resolved.communityId)}`, { replace: true });
    // `invite` is re-parsed each render from the route this effect already keys on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved, member, previewRequested, navigate]);

  // Resolve the bundle even before sign-in, so the consent surface can paint.
  useEffect(() => {
    if (!naddr || !fragment) {
      setError(
        t({ id: "invitePage.error.missingSecret", defaultMessage: "This invite link is missing its secret. Ask for a fresh link." }),
      );
      return;
    }
    if (!invite) {
      setError(t({ id: "invitePage.error.malformed", defaultMessage: "This invite link is malformed or from a newer client." }));
      return;
    }
    let cancelled = false;
    setError(null);
    preview({ invite })
      .then((p) => {
        if (!cancelled) setResolved(p);
      })
      .catch((e) => {
        if (cancelled) return;
        setDissolved(e instanceof DissolvedCommunityError);
        setBlocked(e instanceof BlockedCommunityError);
        setError(inviteErrorText(e, t({ id: "invitePage.error.loadFailed", defaultMessage: "Couldn't load that invite link." })));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [naddr, fragment]);

  const handleAccept = async () => {
    if (!invite || !resolved) return;
    try {
      // Optimistic: the durable join chain runs in the background (failures toast
      // via useCommunityActions).
      const { communityId, name, alreadyMember } = await join({ invite, bundle: resolved.bundle });
      toast({
        title: alreadyMember
          ? t({ id: "invitePage.alreadyMember", defaultMessage: "You're already in this community" })
          : t({ id: "invitePage.joined", defaultMessage: "Joined" }),
        description: name,
      });
      navigate(`/c/${encodeURIComponent(communityId)}`, { replace: true });
    } catch (e) {
      setBanned(e instanceof BannedFromCommunityError);
      setDissolved(e instanceof DissolvedCommunityError);
      setBlocked(e instanceof BlockedCommunityError);
      setError(inviteErrorText(e, t({ id: "invitePage.error.joinFailed", defaultMessage: "Couldn't join with that invite link." })));
    }
  };

  if (blocked) {
    return (
      <>
        <ServerRail />
        <main className="flex-1 min-w-0">
          <CommunityBlocked />
        </main>
      </>
    );
  }

  if (error) {
    return (
      <>
        <ServerRail />
        <main className="flex-1 min-w-0 flex flex-col items-center justify-center gap-4 p-8 text-center">
          {banned ? (
            <Ban className="size-12 text-destructive" />
          ) : (
            <ShieldCheck className="size-12 text-muted-foreground" />
          )}
          <h1 className="text-2xl font-bold">
            {banned ? (
              <FormattedMessage id="invitePage.bannedTitle" defaultMessage="You’re banned" />
            ) : dissolved ? (
              <FormattedMessage id="invitePage.dissolvedTitle" defaultMessage="Community dissolved" />
            ) : (
              <FormattedMessage id="invitePage.failedTitle" defaultMessage="Invite link didn’t work" />
            )}
          </h1>
          <p className="max-w-md text-muted-foreground">{error}</p>
          <Button asChild>
            <Link to="/">
              <FormattedMessage id="invitePage.backToBase" defaultMessage="Back to base" />
            </Link>
          </Button>
        </main>
      </>
    );
  }

  // A requested preview opens the community page next; don't flash the consent surface first.
  if (!resolved || previewRequested) {
    return (
      <>
        <ServerRail />
        <main className="flex-1 min-w-0 flex flex-col items-center justify-center gap-4 p-8 text-center">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
          <p className="text-muted-foreground">
            <FormattedMessage id="invitePage.opening" defaultMessage="Opening the invite…" />
          </p>
        </main>
      </>
    );
  }

  const signInSlot = user ? undefined : (
    <JoinButton
      size="lg"
      className="h-12 min-w-0 sm:flex-1 clip-corner-lg text-base font-medium"
    >
      <FormattedMessage id="invitePage.signInToAccept" defaultMessage="Sign in to accept" />
    </JoinButton>
  );

  return (
    <>
      <ServerRail />
      <main className="flex flex-1 min-w-0 flex-col bg-background h-full">
        <InviteDetail
          onPreview={openPreview}
          bundle={resolved.bundle}
          communityId={resolved.communityId}
          name={resolved.name}
          accepting={isJoining}
          declining={false}
          onAccept={handleAccept}
          onDecline={() => navigate("/")}
          signInSlot={signInSlot}
        />
      </main>
    </>
  );
}

export default InvitePage;
