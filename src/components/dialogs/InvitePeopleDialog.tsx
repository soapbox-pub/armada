import { Check, Copy, Link2, Loader2, PartyPopper, RefreshCw, Share2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useIsBuzzRelay } from "@/buzz/detect";
import { buzzHttpPost } from "@/buzz/http";
import { buildBuzzInviteUrl } from "@/buzz/invite";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  ChromeDialogContent,
} from "@/components/ui/dialog";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useGroupModeration } from "@/hooks/useGroupModeration";
import { useRelayClaim } from "@/hooks/useRelayMembership";
import { useRelayInfo } from "@/hooks/useRelayInfo";
import { toast } from "@/hooks/useToast";
import { common, FormattedMessage, t, useIntl } from "@/i18n";
import { writeClipboardText } from "@/lib/clipboard";
import { buildGroupNaddr, type Nip29Group } from "@/lib/nip29";
import { isFinalRefusal } from "@/lib/relayRefusal";
import { relayToHttpUrl, relayToRouteParam } from "@/lib/platform";
import { canShare, share as nativeShare } from "@/lib/share";
import { shareOrigin } from "@/lib/shareOrigin";

interface InvitePeopleDialogProps {
  relayUrl: string;
  group: Nip29Group;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function randomInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** `code` opens the channel; `claim` the relay, where that takes a code of its own. */
function buildInviteUrl(relayUrl: string, groupId: string, code?: string, claim?: string): string {
  const query = new URLSearchParams();
  if (code) query.set("code", code);
  if (claim && claim !== code) query.set("claim", claim);
  const path = `/s/${relayToRouteParam(relayUrl)}/${encodeURIComponent(groupId)}${query.size ? `?${query}` : ""}`;
  return `${shareOrigin()}${path}`;
}

/** Opening the dialog mints an invite code (kind 9009) and builds a shareable link. */
export function InvitePeopleDialog({ relayUrl, group, open, onOpenChange }: InvitePeopleDialogProps) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const { createInvite } = useGroupModeration(relayUrl, group.id);
  const { mutateAsync: fetchRelayClaim } = useRelayClaim();
  const { isBuzz } = useIsBuzzRelay(relayUrl);
  const { data: relayInfo } = useRelayInfo(relayUrl);
  const [url, setUrl] = useState<string | null>(null);
  /** Null on Buzz relays, which mint over HTTP; empty where the channel needs none. */
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [naddrCopied, setNaddrCopied] = useState(false);
  const [error, setError] = useState(false);

  // Cross-client identifier: kind-39000 naddr + `?invite=<code>`. Needs the relay's NIP-11 `self` key.
  const relaySelf = relayInfo?.self || relayInfo?.pubkey;
  const naddr =
    relaySelf && code !== null
      ? buildGroupNaddr({ relaySelf, groupId: group.id, relay: relayUrl, inviteCode: code || undefined })
      : undefined;

  const generate = useCallback(async () => {
    setError(false);
    try {
      // Buzz mints over HTTP (NIP-98 POST /api/invites; kind 9009 is a no-op there).
      if (isBuzz) {
        if (!user) throw new Error("Sign in to mint invites");
        const origin = relayToHttpUrl(relayUrl).replace(/\/$/, "");
        const res = await buzzHttpPost<{ code: string; url: string }>(
          user.signer,
          `${origin}/api/invites`,
          {},
        );
        // Rebuild the relay's landing URL on the Armada host so it deep-links into the
        // app, with the relay in `?r=` so the claim still targets it.
        setCode(null);
        setUrl(buildBuzzInviteUrl(shareOrigin(), relayUrl, res.code));
        return;
      }
      // A relay's own invite (kind 28935) lets someone onto the relay, not into a closed
      // channel: that takes a NIP-29 code (kind 9009), and the link carries both.
      const claim = await fetchRelayClaim(relayUrl);
      let inviteCode = group.isClosed ? undefined : claim;
      if (!inviteCode) {
        inviteCode = randomInviteCode();
        try {
          await createInvite.mutateAsync({ code: inviteCode });
        } catch (e) {
          // pyramid mints none for a channel anyone can join, and relay29 none at all: the plain
          // link still lets people in, or ask to be.
          if (!isFinalRefusal(e)) throw e;
          inviteCode = "";
        }
      }
      setCode(inviteCode);
      setUrl(buildInviteUrl(relayUrl, group.id, inviteCode, claim));
    } catch {
      setError(true);
    }
  }, [createInvite, fetchRelayClaim, relayUrl, group.id, group.isClosed, isBuzz, user]);

  useEffect(() => {
    if (open) {
      setUrl(null);
      setCode(null);
      setCopied(false);
      setNaddrCopied(false);
      setError(false);
      void generate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const copy = () => {
    if (!url) return;
    writeClipboardText(url).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      },
      () => toast({ title: t({ id: "invitePeopleDialog.copyFailed", defaultMessage: "Copy failed" }), variant: "destructive" }),
    );
  };

  const copyNaddr = () => {
    if (!naddr) return;
    writeClipboardText(naddr).then(
      () => {
        setNaddrCopied(true);
        setTimeout(() => setNaddrCopied(false), 1800);
      },
      () => toast({ title: t({ id: "invitePeopleDialog.copyFailed", defaultMessage: "Copy failed" }), variant: "destructive" }),
    );
  };

  const share = () => {
    if (!url) return;
    void nativeShare({
      title: t({ id: "invitePeopleDialog.shareTitle", defaultMessage: "Join #{name} on Armada" }, { name: group.name }),
      text: t({ id: "invitePeopleDialog.shareText", defaultMessage: "You're invited to #{name}!" }, { name: group.name }),
      url,
    });
  };

  const showShare = canShare();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ChromeDialogContent
        title={intl.formatMessage(
          { id: "invitePeopleDialog.title", defaultMessage: "Invite people to #{name}" },
          { name: group.name },
        )}
      >
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-12 items-center justify-center clip-corner-lg bg-primary/15 text-primary">
            <PartyPopper className="size-6" />
          </div>
          <h2 className="chrome-dialog-title font-mono font-bold lowercase tracking-tight text-foreground">
            <FormattedMessage id="invitePeopleDialog.heading" defaultMessage="invite people" />
          </h2>
          <p className="text-sm text-muted-foreground">
            {code === "" && group.isClosed ? (
              <FormattedMessage
                id="invitePeopleDialog.introAsk"
                defaultMessage="This server has no invite codes. Share this link and people can ask to join <hl>#{name}</hl>; you let them in."
                values={{ name: group.name, hl: (chunks) => <span className="text-foreground">{chunks}</span> }}
              />
            ) : (
              <FormattedMessage
                id="invitePeopleDialog.intro"
                defaultMessage="Share this link and anyone who opens it joins <hl>#{name}</hl> instantly."
                values={{ name: group.name, hl: (chunks) => <span className="text-foreground">{chunks}</span> }}
              />
            )}
          </p>
        </div>

        <div className="mt-6 space-y-4 min-w-0">
          {error ? (
            <div className="text-center space-y-3 py-2">
              <p className="text-sm text-muted-foreground">
                <FormattedMessage id="invitePeopleDialog.createFailed" defaultMessage="Couldn't create an invite link." />
              </p>
              <Button variant="secondary" onClick={generate}>
                <RefreshCw className="size-4 mr-2" /> <FormattedMessage {...common.tryAgain} />
              </Button>
            </div>
          ) : !url ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> <FormattedMessage id="invitePeopleDialog.creating" defaultMessage="Creating your invite link…" />
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={copy}
                className="group w-full min-w-0 max-w-full overflow-hidden flex items-center gap-2 clip-corner-lg bg-background/40 px-3 py-3 text-left transition-colors hover:bg-background/70"
              >
                <Link2 className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 min-w-0 truncate font-mono text-sm">{url}</span>
                {copied
                  ? <Check className="size-4 shrink-0 text-primary" />
                  : <Copy className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />}
              </button>

              <div className="flex gap-2">
                <Button className="flex-1 clip-corner-lg" onClick={copy}>
                  {copied
                    ? <><Check className="size-4 mr-2" /> <FormattedMessage {...common.copied} /></>
                    : <><Copy className="size-4 mr-2" /> <FormattedMessage {...common.copyLink} /></>}
                </Button>
                {showShare && (
                  <Button variant="secondary" className="clip-corner-lg" onClick={share} aria-label={intl.formatMessage(common.share)}>
                    <Share2 className="size-4" />
                  </Button>
                )}
              </div>

              {code && group.isClosed && (
                <p className="text-center text-xs text-muted-foreground">
                  <FormattedMessage
                    id="invitePeopleDialog.onceOnly"
                    defaultMessage="Some servers accept each link only once. If so, make a new one per person by reopening this."
                  />
                </p>
              )}

              {/* Other Nostr clients pre-fill the invite code on the kind-9021 join. */}
              {naddr && (
                <button
                  type="button"
                  onClick={copyNaddr}
                  className="relative mx-auto flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-3.5"
                >
                  {naddrCopied
                    ? <Check className="size-3.5 text-primary" />
                    : <Copy className="size-3.5" />}
                  {naddrCopied
                    ? <FormattedMessage id="invitePeopleDialog.copiedNaddr" defaultMessage="Copied naddr" />
                    : <FormattedMessage id="invitePeopleDialog.copyNaddr" defaultMessage="Copy naddr for other Nostr apps" />}
                </button>
              )}
            </>
          )}
        </div>
      </ChromeDialogContent>
    </Dialog>
  );
}
