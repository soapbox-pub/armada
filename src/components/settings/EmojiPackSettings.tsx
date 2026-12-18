import { Globe, Loader2, Lock, Pencil, Plus, Smile, Trash2 } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Link } from "react-router-dom";

import { CustomEmojiImg } from "@/components/chat/CustomEmoji";
import { SettingsRow } from "@/components/settings/SettingsSection";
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
import { Button } from "@/components/ui/button";
import { FallbackImage } from "@/components/ui/FallbackImage";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import {
  emojiPackEntries,
  emojiPackName,
  emojiPackPicture,
  useAddEmojiPack,
  useMyEmojiPacks,
  useMyPublishedPacks,
  useRemoveEmojiPack,
  useShareEmojiPack,
  type MyEmojiPack,
} from "@/hooks/useEmojiPacks";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t, useIntl } from "@/i18n";

import type { NostrRumor } from "@/lib/nostrRumor";
import { parseAddr } from "@/lib/parseAddr";

const EmojiPackDialog = lazy(() =>
  import("@/components/discover/EmojiPackDialog").then((m) => ({ default: m.EmojiPackDialog })),
);

const packIconPlaceholder = (
  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground/5 text-primary">
    <Smile className="size-4" />
  </span>
);

const PREVIEW_LIMIT = 8;

/**
 * The user's emoji packs: ones they published (editable) and ones they added from others
 * (kind-10030 `a` refs, removable). An own pack that is also on the list is shown once,
 * under Published, and can be removed from there.
 */
export function EmojiPackSettings() {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const published = useMyPublishedPacks();
  const added = useMyEmojiPacks();
  const [dialog, setDialog] = useState<{ edit?: NostrRumor } | null>(null);

  const loading = (published.isLoading && !published.data) || (added.isLoading && !added.data);
  const publishedPacks = published.data ?? [];
  const addedCoords = new Set((added.data ?? []).map((p) => p.coord));
  const addedFromOthers = (added.data ?? []).filter((p) => p.coord.split(":")[1] !== user?.pubkey);

  let body;
  if (loading) {
    body = (
      <SettingsRow>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          <FormattedMessage id="emojiPackSettings.loading" defaultMessage="Loading your emoji packs…" />
        </div>
      </SettingsRow>
    );
  } else {
    body = (
      <>
        {publishedPacks.length > 0 && (
          <>
            <GroupLabel title={intl.formatMessage({ id: "emojiPackSettings.yours", defaultMessage: "Yours" })} count={publishedPacks.length} />
            {publishedPacks.map((pack) => (
              <PackRow
                key={pack.coord}
                pack={pack}
                removable={addedCoords.has(pack.coord)}
                onEdit={(edit) => setDialog({ edit })}
              />
            ))}
          </>
        )}
        {addedFromOthers.length > 0 && (
          <>
            <GroupLabel title={intl.formatMessage({ id: "emojiPackSettings.added", defaultMessage: "Added" })} count={addedFromOthers.length} />
            {addedFromOthers.map((pack) => (
              <PackRow key={pack.coord} pack={pack} removable />
            ))}
          </>
        )}
        {added.isError ? (
          <SettingsRow>
            <p className="text-sm text-muted-foreground">
              <FormattedMessage id="emojiPackSettings.readError" defaultMessage="Couldn't read your emoji list. Check your connection and try again." />
            </p>
          </SettingsRow>
        ) : publishedPacks.length === 0 && addedFromOthers.length === 0 && (
          <SettingsRow>
            <p className="text-sm text-muted-foreground">
              <FormattedMessage
                id="emojiPackSettings.empty"
                defaultMessage="No emoji packs yet. Browse and add packs in <link>Discover</link>, or create your own."
                values={{
                  link: (chunks) => (
                    <Link to="/discover?tab=emojis" className="text-primary hover:underline">
                      {chunks}
                    </Link>
                  ),
                }}
              />
            </p>
          </SettingsRow>
        )}
      </>
    );
  }

  return (
    <>
      {body}
      <SettingsRow>
        <Button
          variant="secondary"
          className="w-full clip-corner-lg"
          onClick={() => setDialog({})}
        >
          <Plus className="size-4" />
          <FormattedMessage id="emojiPackSettings.create" defaultMessage="Create emoji pack" />
        </Button>
      </SettingsRow>

      {dialog && (
        <Suspense fallback={null}>
          <EmojiPackDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            editEvent={dialog.edit}
          />
        </Suspense>
      )}
    </>
  );
}

function GroupLabel({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-center gap-2 px-4 pt-3 pb-1.5">
      <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </span>
      <span className="text-2xs tabular-nums text-muted-foreground/70">{count}</span>
    </div>
  );
}

function PackRow({
  pack,
  removable,
  onEdit,
}: {
  pack: MyEmojiPack;
  /** On the user's 10030 list, so it can be taken off it. */
  removable: boolean;
  onEdit?: (event: NostrRumor) => void;
}) {
  const intl = useIntl();
  const { mutateAsync: removePack, isPending } = useRemoveEmojiPack();
  const { mutateAsync: sharePack, isPending: sharing } = useShareEmojiPack();
  const { mutateAsync: addPack, isPending: adding } = useAddEmojiPack();
  const [removed, setRemoved] = useState(false);
  const [added, setAdded] = useState(false);
  const [confirmShare, setConfirmShare] = useState(false);
  // A private pack that didn't decrypt shows empty: editing or sharing it would publish that.
  const readable = pack.privateReadable !== false;

  const name = pack.event ? emojiPackName(pack.event) : pack.coord.split(":")[2] || intl.formatMessage({ id: "emojiPackSettings.fallbackName", defaultMessage: "Emoji pack" });
  const picture = pack.event ? emojiPackPicture(pack.event) : undefined;
  const entries = pack.event ? emojiPackEntries(pack.event) : [];
  const visible = entries.slice(0, PREVIEW_LIMIT);
  const extra = entries.length - visible.length;

  // Avoid a flash before the query invalidation removes it. An own pack stays listed
  // (it is still published); it just loses its remove action.
  if (removed && !onEdit) return null;

  const onRemove = async () => {
    try {
      await removePack({ coord: pack.coord });
      setRemoved(true);
      setAdded(false);
      toast({ title: t({ id: "emojiPackSettings.removed", defaultMessage: "Emoji pack removed" }), description: name });
    } catch (e) {
      toast({
        title: t({ id: "emojiPackSettings.removeFailed", defaultMessage: "Couldn't remove pack" }),
        description: e instanceof Error ? e.message : t({ id: "emojiPackSettings.publishFailed", defaultMessage: "Publishing failed." }),
        variant: "destructive",
      });
    }
  };

  // An own pack not on the list, as one saved by a Discord import: nothing else adds it.
  const onAdd = async () => {
    // A `d` may itself hold ":" (NIP-01), so the coordinate is parsed, not split.
    const addr = parseAddr(pack.coord);
    if (!addr) return;
    try {
      await addPack({ pubkey: addr.pubkey, identifier: addr.identifier });
      setAdded(true);
      setRemoved(false);
      toast({ title: t({ id: "emojiPackSettings.addedToast", defaultMessage: "{name} was added to your emojis" }, { name }) });
    } catch (e) {
      toast({
        title: t({ id: "emojiPackSettings.addFailed", defaultMessage: "Couldn't add pack" }),
        description: e instanceof Error ? e.message : t({ id: "emojiPackSettings.publishFailed", defaultMessage: "Publishing failed." }),
        variant: "destructive",
      });
    }
  };

  const onShare = async () => {
    setConfirmShare(false);
    try {
      await sharePack({ identifier: parseAddr(pack.coord)?.identifier ?? "" });
      toast({ title: t({ id: "emojiPackSettings.shared", defaultMessage: "Emoji pack published" }), description: name });
    } catch (e) {
      toast({
        title: t({ id: "emojiPackSettings.shareFailed", defaultMessage: "Couldn't publish pack" }),
        description: e instanceof Error ? e.message : t({ id: "emojiPackSettings.publishFailed", defaultMessage: "Publishing failed." }),
        variant: "destructive",
      });
    }
  };

  return (
    <SettingsRow>
      <div className="flex items-center gap-3">
        {picture ? (
          <FallbackImage
            src={picture}
            className="size-8 shrink-0 rounded-md object-cover border border-chrome"
            fallback={packIconPlaceholder}
          />
        ) : (
          packIconPlaceholder
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-sm font-medium leading-tight truncate">{name}</span>
            {pack.isPrivate && (
              <span className="flex shrink-0 items-center gap-1 rounded-full bg-secondary px-1.5 py-px text-2xs text-muted-foreground">
                <Lock className="size-2.5" />
                <FormattedMessage id="emojiPackSettings.private" defaultMessage="Private" />
              </span>
            )}
          </div>
          {visible.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {visible.map((e) => (
                <CustomEmojiImg
                  key={e.shortcode}
                  name={e.shortcode}
                  url={e.url}
                  className="h-5 w-5 object-contain"
                />
              ))}
              {extra > 0 && (
                <span className="text-xs text-muted-foreground">+{extra}</span>
              )}
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">
              {!pack.event
                ? intl.formatMessage({ id: "emojiPackSettings.detailsFailed", defaultMessage: "Pack details couldn't be loaded." })
                : !readable
                  ? intl.formatMessage({ id: "emojiPackSettings.decryptFailed", defaultMessage: "Couldn't decrypt this pack." })
                  : intl.formatMessage({ id: "emojiPackSettings.noEmojis", defaultMessage: "This pack has no emojis." })}
            </div>
          )}
        </div>
        {onEdit && !removable && !added && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={onAdd}
            disabled={adding || !pack.event || !readable}
            aria-label={intl.formatMessage({ id: "emojiPackSettings.add", defaultMessage: "Add {name} to your emojis" }, { name })}
            title={intl.formatMessage({ id: "emojiPackSettings.add", defaultMessage: "Add {name} to your emojis" }, { name })}
          >
            {adding ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
          </Button>
        )}
        {onEdit && pack.isPrivate && readable && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => setConfirmShare(true)}
            disabled={sharing}
            aria-label={intl.formatMessage({ id: "emojiPackSettings.share", defaultMessage: "Publish {name}" }, { name })}
            title={intl.formatMessage({ id: "emojiPackSettings.share", defaultMessage: "Publish {name}" }, { name })}
          >
            {sharing ? <Loader2 className="size-4 animate-spin" /> : <Globe className="size-4" />}
          </Button>
        )}
        {onEdit && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => pack.event && onEdit(pack.event)}
            disabled={!pack.event || !readable}
            aria-label={intl.formatMessage({ id: "emojiPackSettings.edit", defaultMessage: "Edit {name}" }, { name })}
          >
            <Pencil className="size-4" />
          </Button>
        )}
        {removable && !removed && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-destructive"
            onClick={onRemove}
            disabled={isPending}
            aria-label={onEdit
              ? intl.formatMessage({ id: "emojiPackSettings.removeOwn", defaultMessage: "Remove {name} from your emojis" }, { name })
              : intl.formatMessage({ id: "emojiPackSettings.remove", defaultMessage: "Remove {name}" }, { name })}
          >
            {isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Trash2 className="size-4" />
            )}
          </Button>
        )}
      </div>
      <AlertDialog open={confirmShare} onOpenChange={setConfirmShare}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage id="emojiPackSettings.shareTitle" defaultMessage="Publish {name}?" values={{ name }} />
            </AlertDialogTitle>
            <AlertDialogDescription>
              <FormattedMessage
                id="emojiPackSettings.shareDescription"
                defaultMessage="Anyone will be able to find, see and add it. Relays keep what they're sent, so it can't be made private again."
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <FormattedMessage id="emojiPackSettings.shareCancel" defaultMessage="Keep private" />
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void onShare()}>
              <FormattedMessage id="emojiPackSettings.shareConfirm" defaultMessage="Publish" />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsRow>
  );
}
