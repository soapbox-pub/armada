import { Plus } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { useNavigate } from "react-router-dom";

import { ArmadaCrest, ArmadaCrestKeyframes } from "@/components/brand/ArmadaCrest";
import { CommunitySea } from "@/components/discover/CommunitySea";
import { ImportFromDiscordButton } from "@/components/ImportFromDiscord";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { FormattedMessage } from "@/i18n";
import { cn } from "@/lib/utils";

const AddDialog = lazy(() =>
  import("@/components/dialogs/AddDialog").then((m) => ({ default: m.AddDialog })),
);

/** The active theme's primary hue (`--primary` is "H S% L%"), else Armada's rose. */
function themePrimaryHue(): number {
  const raw = typeof document === "undefined" ? "" : getComputedStyle(document.documentElement).getPropertyValue("--primary");
  const hue = Number.parseFloat(raw);
  return Number.isFinite(hue) ? hue : 330;
}

/** The art fades in from the left by its own alpha over the card, not under an overlay: an
 * overlay clipped to the same shape lets the art's edge pixels show through as a fringe. */
const ART_FADE = "[mask-image:linear-gradient(to_right,transparent,rgb(0_0_0/0.15)_50%,rgb(0_0_0/0.7))]";

/** First Discover tile: found your own community. Signed-out visitors go to the welcome page. */
export function CreateCommunityCard({ className }: { className?: string }) {
  const { user } = useCurrentUser();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [primaryHue] = useState(themePrimaryHue);

  const onCreate = () => {
    if (user) setOpen(true);
    else navigate("/");
  };

  return (
    <div
      className={cn(
        // The listing strips' shape, so it sits in their grid as one more.
        "relative isolate flex w-full gap-3 overflow-hidden clip-corner-lg bg-card p-3 sm:p-4",
        className,
      )}
    >
      {/* Armada's own sea, in the theme's primary, faded under the text like a listing's art. */}
      <div aria-hidden className={cn("absolute inset-0 -z-10 overflow-hidden clip-corner-lg", ART_FADE)}>
        <CommunitySea communityId="armada" hue={primaryHue} className="rounded-[0.55rem]" />
      </div>
      <span className="flex size-12 shrink-0 items-center justify-center clip-corner-lg bg-chrome sm:size-14">
        <ArmadaCrest size={36} />
      </span>

      <div className="flex min-w-0 flex-1 flex-col">
        <p className="font-mono font-bold lowercase leading-tight tracking-tight">
          <FormattedMessage id="createCommunityCard.heading" defaultMessage="create your own" />
        </p>
        <p className="mt-0.5 text-sm text-muted-foreground">
          <FormattedMessage id="createCommunityCard.subtitle" defaultMessage="An encrypted community that runs without a server." />
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          <FormattedMessage id="createCommunityCard.body" defaultMessage="Yours in seconds. Invite people when you're ready." />
        </p>
        {/* Stacked: side by side in a strip, both labels were squeezed. */}
        <div className="mt-auto flex flex-col gap-1.5 pt-4">
          <Button className="h-10 w-full clip-corner-lg font-semibold" onClick={onCreate}>
            <Plus className="size-4" />
            <FormattedMessage id="createCommunityCard.createCommunity" defaultMessage="Create community" />
          </Button>
          <ImportFromDiscordButton className="h-10" />
        </div>
      </div>

      <ArmadaCrestKeyframes />
      {open && (
        <Suspense fallback={null}>
          <AddDialog open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </div>
  );
}
