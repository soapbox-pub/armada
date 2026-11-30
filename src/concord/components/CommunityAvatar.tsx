import { useDecryptedImage } from "@/concord/hooks/useDecryptedImage";
import type { ImagePointer } from "@/concord/lib/types";
import { communityHue, communityWash } from "@/concord/lib/communityArt";
import { cn } from "@/lib/utils";

/** The community icon, decrypted with the invite's key; initial on the wash as fallback. */
export function CommunityAvatar({
  name,
  communityId,
  icon,
  held = false,
  className,
}: {
  name: string;
  communityId: string;
  icon: ImagePointer | undefined;
  /** A stranger's invite: its art isn't fetched (it is theirs to choose), the wash stands in. */
  held?: boolean;
  className?: string;
}) {
  const iconUrl = useDecryptedImage(held ? undefined : icon);

  return (
    <span
      style={iconUrl ? undefined : { backgroundImage: communityWash(communityHue(communityId)) }}
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden clip-corner-lg bg-secondary font-bold uppercase leading-none text-foreground/80",
        className,
      )}
    >
      {iconUrl ? (
        <img src={iconUrl} alt="" className="size-full object-cover" />
      ) : (
        name.trim().charAt(0).toUpperCase() || "·"
      )}
    </span>
  );
}
