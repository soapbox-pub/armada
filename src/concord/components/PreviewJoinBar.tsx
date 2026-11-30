import { Check, Eye, Loader2 } from "lucide-react";

import { JoinButton } from "@/components/auth/JoinButton";
import { Button } from "@/components/ui/button";
import { useCommunityActions } from "@/concord/hooks/useCommunityActions";
import { useAcceptDirectInvite } from "@/concord/hooks/useDirectInvites";
import { useCommunityPreview } from "@/concord/lib/communityPreview";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t } from "@/i18n";

/** The strip above a previewed community's timeline. */
export function PreviewBanner() {
  return (
    <div className="mx-gutter mt-2 flex shrink-0 items-center gap-2 clip-corner-lg bg-primary/10 px-3 py-2 text-sm">
      <Eye className="size-4 shrink-0 text-primary" />
      <p className="min-w-0 flex-1">
        <FormattedMessage id="previewJoinBar.banner" defaultMessage="You're previewing this community without joining it." />
      </p>
    </div>
  );
}

/** Stands in for the composer of a previewed community: joining is the one action. */
export function PreviewJoinBar({ communityId }: { communityId: string }) {
  const { user } = useCurrentUser();
  const preview = useCommunityPreview(communityId);
  const { join, isJoining } = useCommunityActions();
  const { mutateAsync: accept, isPending: accepting } = useAcceptDirectInvite();
  const busy = isJoining || accepting;

  const handleJoin = async () => {
    if (!preview) return;
    try {
      // Once the membership lands the preview ends by itself: the page stops previewing.
      const { name } =
        preview.source.kind === "link"
          ? await join({ invite: preview.source.invite, bundle: preview.source.bundle })
          : await accept({ invite: preview.source.invite });
      toast({ title: t({ id: "previewJoinBar.joined", defaultMessage: "Joined" }), description: name });
    } catch (e) {
      toast({
        title: t({ id: "previewJoinBar.joinFailed", defaultMessage: "Couldn't join" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    }
  };

  return (
    <div className="mx-gutter mb-[max(0.75rem,var(--bottom-chrome-pad))] sidebar:mb-3 mt-1 flex items-center gap-3 clip-corner-lg bg-muted/60 px-3 py-3">
      <Eye className="size-5 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        <FormattedMessage id="previewJoinBar.prompt" defaultMessage="Join to send messages and react." />
      </p>
      {user ? (
        <Button size="sm" className="shrink-0 clip-corner-lg touch:h-11" onClick={() => void handleJoin()} disabled={busy || !preview}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          <FormattedMessage id="previewJoinBar.join" defaultMessage="Join" />
        </Button>
      ) : (
        <JoinButton size="sm" className="shrink-0 clip-corner-lg touch:h-11">
          <FormattedMessage id="previewJoinBar.signInToJoin" defaultMessage="Sign in to join" />
        </JoinButton>
      )}
    </div>
  );
}
