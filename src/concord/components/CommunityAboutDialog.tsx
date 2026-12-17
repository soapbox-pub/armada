import { CommunityBannerArt, CommunityCardIcon } from "@/components/discover/CommunityCardArt";
import { DisplayName } from "@/components/DisplayName";
import { UserAvatar } from "@/components/UserAvatar";
import { Dialog, ChromeDialogContent } from "@/components/ui/dialog";
import { useDecryptedImage } from "@/concord/hooks/useDecryptedImage";
import type { ImagePointer } from "@/concord/lib/types";
import { useAuthor } from "@/hooks/useAuthor";
import { FormattedMessage, useIntl } from "@/i18n";
import { getDisplayName } from "@/lib/getDisplayName";

/**
 * A community's info card: its banner (or Discover's sea) across the top, its icon,
 * name, owner, channel count and whole description. Opened from its header menu.
 */
export function CommunityAboutDialog({
  open,
  onOpenChange,
  communityId,
  name,
  description,
  icon,
  banner,
  owner,
  channels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  communityId: string;
  name: string;
  description: string;
  icon: ImagePointer | undefined;
  banner: ImagePointer | undefined;
  owner: string | undefined;
  /** The fold's Channels; the deleted ones aren't counted. */
  channels: ReadonlyMap<string, { deleted?: boolean }> | undefined;
}) {
  const intl = useIntl();
  const iconUrl = useDecryptedImage(icon);
  const bannerUrl = useDecryptedImage(banner);
  const ownerAuthor = useAuthor(owner);
  const ownerMetadata = ownerAuthor.data?.metadata;
  const ownerName = owner ? getDisplayName(ownerMetadata, owner) : "";
  let channelCount = 0;
  for (const c of channels?.values() ?? []) if (!c.deleted) channelCount++;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ChromeDialogContent
        title={intl.formatMessage({ id: "communityAboutDialog.title", defaultMessage: "About {name}" }, { name })}
        contentClassName="overflow-hidden p-0 sm:p-0"
      >
        <div aria-hidden className="h-32 w-full overflow-hidden sm:h-40">
          <CommunityBannerArt communityId={communityId} bannerUrl={bannerUrl} iconUrl={iconUrl} />
        </div>
        <div className="px-5 pb-5 sm:px-7 sm:pb-7">
          {/* The panel's colour around the icon lifts it off the banner it overlaps. */}
          <div className="-mt-10 inline-flex clip-corner-lg bg-chrome p-1">
            <CommunityCardIcon iconUrl={iconUrl} name={name} className="size-20 text-2xl sm:size-20 sm:text-2xl" />
          </div>
          <h2 className="mt-2 break-words text-xl font-semibold leading-tight">{name}</h2>
          {owner && (
            <div className="mt-2 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
              <UserAvatar
                pubkey={owner}
                metadata={ownerMetadata}
                imeta={ownerAuthor.data?.imeta?.picture}
                name={ownerName}
                className="size-5 shrink-0"
                fallbackClassName="text-monogram"
              />
              <span className="min-w-0 break-words">
                <FormattedMessage
                  id="communityListingCard.ownedBy"
                  defaultMessage="Owned by {name}"
                  values={{ name: <DisplayName pubkey={owner} name={ownerName} /> }}
                />
              </span>
            </div>
          )}
          {channelCount > 0 && (
            <p className="mt-1 text-sm text-muted-foreground">
              <FormattedMessage
                id="communityListingCard.channelCount"
                defaultMessage="{count, plural, one {# channel} other {# channels}}"
                values={{ count: channelCount }}
              />
            </p>
          )}
          {description && (
            <p className="mt-4 max-h-[45vh] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">
              {description}
            </p>
          )}
        </div>
      </ChromeDialogContent>
    </Dialog>
  );
}
