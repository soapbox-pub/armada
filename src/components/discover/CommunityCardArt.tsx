import { CommunitySea } from "@/components/discover/CommunitySea";
import { ThumbImg } from "@/components/ui/ThumbImg";
import { AVATAR_LOOPS } from "@/components/ui/avatarLoops";
import { cn } from "@/lib/utils";

/** The art fades in from the left by its own alpha over the card, not under an overlay: an
 * overlay clipped to the same shape lets the art's edge pixels show through as a fringe. */
const ART_FADE = "[mask-image:linear-gradient(to_right,transparent,rgb(0_0_0/0.15)_50%,rgb(0_0_0/0.7))]";

/** clip-corner-lg's radius, for the art that fills a card. */
const ART_RADIUS = "rounded-[0.55rem]";

interface ArtProps {
  communityId: string;
  bannerUrl: string | null;
  iconUrl: string | null;
}

/** A community's banner filling its box, else the sea drawn from its id and icon. */
export function CommunityBannerArt({ communityId, bannerUrl, iconUrl, className }: ArtProps & { className?: string }) {
  return bannerUrl ? (
    <ThumbImg src={bannerUrl} alt="" loading="lazy" loops={AVATAR_LOOPS} className={cn("size-full object-cover", className)} />
  ) : (
    <CommunitySea communityId={communityId} iconUrl={iconUrl ?? undefined} className={className} />
  );
}

/**
 * A listing card's backdrop: the banner art behind the whole card, fading in from the
 * left. Sits in a `relative isolate` card shaped `clip-corner-lg`.
 */
export function CommunityCardArt(props: ArtProps) {
  return (
    // The art rounds its own corners as well as sitting in the card's shape: a GPU layer
    // clipped only by an ancestor's radius shows jagged pixels on its rounded corners.
    <div aria-hidden className={cn("absolute inset-0 -z-10 overflow-hidden clip-corner-lg", ART_FADE)}>
      <CommunityBannerArt {...props} className={ART_RADIUS} />
    </div>
  );
}

/** A community card's icon tile, or the name's initial without one. */
export function CommunityCardIcon({ iconUrl, name, className }: { iconUrl: string | null; name: string; className?: string }) {
  return (
    <span
      className={cn(
        "flex size-12 shrink-0 items-center justify-center overflow-hidden clip-corner-lg bg-muted text-base font-semibold text-foreground/80 sm:size-14 sm:text-lg",
        className,
      )}
    >
      {iconUrl ? (
        <ThumbImg src={iconUrl} alt="" loading="lazy" loops={AVATAR_LOOPS} className="size-full object-cover" />
      ) : (
        name.charAt(0).toUpperCase() || "·"
      )}
    </span>
  );
}
