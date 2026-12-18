import { ImagePlus, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { memo, useEffect, useRef, useState, type ChangeEvent } from "react";

import { SettingsGroup, SettingsRow } from "@/components/settings/SettingsSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useDecryptedImage } from "@/concord/hooks/useDecryptedImage";
import { useEmojiSet, useEmojiSetActions } from "@/concord/hooks/useEmojiSet";
import { EMOJI_IMAGE_READ, EMOJI_MIMES, EMOJI_SET_CAP, isEmojiShortcode, type EmojiEntry } from "@/concord/lib/emojiSet";
import type { Community } from "@/concord/lib/types";
import { useConfirm } from "@/hooks/useConfirm";
import { useStableCallback } from "@/hooks/useStableCallback";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t, useIntl } from "@/i18n";

const ACCEPT = EMOJI_MIMES.join(",");

/**
 * Community settings › Emoji: the Community's Emoji Set (CORD-04 §11), listed for every
 * member and edited by `MANAGE_EMOJI` holders. The fold judges every edit, so gating here
 * is a convenience.
 */
export function CommunityEmojiSection({ community }: { community: Community }) {
  const intl = useIntl();
  const { state, entries, canManage, retry } = useEmojiSet(community);
  const { add, rename, remove, startOver } = useEmojiSetActions(community);
  const { confirm, dialog } = useConfirm();
  const pickRef = useRef<HTMLInputElement>(null);
  const busy = add.isPending || rename.isPending || remove.isPending || startOver.isPending;
  const full = entries.length >= EMOJI_SET_CAP;
  const editable = canManage && state.status === "ready";

  const pick = () => pickRef.current?.click();

  const handleFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    if (files.length === 0) return;
    try {
      const { added, failed } = await add.mutateAsync(files);
      toast({
        title: t({ id: "communityEmoji.added", defaultMessage: "{count, plural, one {Emoji added} other {# emoji added}}" }, { count: added }),
        description: failed.length > 0
          ? t({ id: "communityEmoji.someFailed", defaultMessage: "{count, plural, one {# image was skipped: {reason}} other {# images were skipped. First: {reason}}}" }, { count: failed.length, reason: failed[0].reason })
          : undefined,
      });
    } catch (e) {
      toast({
        title: t({ id: "communityEmoji.addFailed", defaultMessage: "Couldn't add emoji" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    }
  };

  const handleRename = useStableCallback(async (from: string, to: string): Promise<boolean> => {
    try {
      await rename.mutateAsync({ from, to });
      return true;
    } catch (e) {
      toast({
        title: t({ id: "communityEmoji.renameFailed", defaultMessage: "Couldn't rename :{shortcode}:" }, { shortcode: from }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
      return false;
    }
  });

  const handleRemove = useStableCallback(async (entry: EmojiEntry) => {
    const ok = await confirm(
      t({ id: "communityEmoji.removeConfirm", defaultMessage: "Remove :{shortcode}: from this community's emoji? Messages that already use it keep showing it." }, { shortcode: entry.shortcode }),
      { destructive: true, confirmLabel: t({ id: "communityEmoji.remove", defaultMessage: "Remove" }) },
    );
    if (!ok) return;
    try {
      await remove.mutateAsync(entry.shortcode);
    } catch (e) {
      toast({
        title: t({ id: "communityEmoji.removeFailed", defaultMessage: "Couldn't remove :{shortcode}:" }, { shortcode: entry.shortcode }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    }
  });

  const handleStartOver = async () => {
    const ok = await confirm(
      t({ id: "communityEmoji.startOverConfirm", defaultMessage: "This community's emoji list can't be loaded from anywhere. Start a new, empty list? Every emoji in the old one is lost, though messages that used them keep showing them." }),
      { destructive: true, confirmLabel: t({ id: "communityEmoji.startOver", defaultMessage: "Start over" }) },
    );
    if (!ok) return;
    try {
      await startOver.mutateAsync();
    } catch (e) {
      toast({
        title: t({ id: "communityEmoji.startOverFailed", defaultMessage: "Couldn't start a new list" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    }
  };

  return (
    <div className="space-y-5">
      <SettingsGroup
        title={intl.formatMessage({ id: "communityEmoji.title", defaultMessage: "Emoji" })}
        action={editable ? (
          <Button
            size="icon"
            variant="ghost"
            className="size-8 touch:size-11 shrink-0 text-muted-foreground"
            onClick={pick}
            disabled={busy || full}
            aria-label={intl.formatMessage({ id: "communityEmoji.upload", defaultMessage: "Upload emoji" })}
            title={intl.formatMessage({ id: "communityEmoji.upload", defaultMessage: "Upload emoji" })}
          >
            {add.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
          </Button>
        ) : undefined}
        footer={
          <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span>
              <FormattedMessage
                id="communityEmoji.footer"
                defaultMessage="Members can use these in messages and reactions as :shortcode:. They're encrypted, so only members can see them."
              />
            </span>
            {state.status === "ready" && (
              <span className="tabular-nums">
                <FormattedMessage
                  id="communityEmoji.count"
                  defaultMessage="{count} of {max}"
                  values={{ count: entries.length, max: EMOJI_SET_CAP }}
                />
              </span>
            )}
          </span>
        }
      >
        {state.status === "loading" && <LoadingRows />}

        {state.status === "unavailable" && (
          <SettingsRow>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 text-sm text-muted-foreground">
                <FormattedMessage
                  id="communityEmoji.unavailable"
                  defaultMessage="Couldn't load this community's emoji. Nothing can be changed until they load."
                />
              </p>
              <div className="flex shrink-0 gap-2">
                <Button variant="secondary" className="clip-corner-lg h-8 touch:h-11" onClick={retry} disabled={busy}>
                  <RotateCcw className="size-4" />
                  <FormattedMessage id="communityEmoji.retry" defaultMessage="Try again" />
                </Button>
                {canManage && (
                  <Button variant="ghost" className="h-8 touch:h-11 text-destructive hover:text-destructive" onClick={handleStartOver} disabled={busy}>
                    <FormattedMessage id="communityEmoji.startOver" defaultMessage="Start over" />
                  </Button>
                )}
              </div>
            </div>
          </SettingsRow>
        )}

        {state.status === "ready" && entries.length === 0 && (
          <SettingsRow>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 text-sm text-muted-foreground">
                {canManage ? (
                  <FormattedMessage id="communityEmoji.emptyManage" defaultMessage="No custom emoji yet. Upload PNG, GIF, WebP or JPEG images; each becomes an emoji named after its file." />
                ) : (
                  <FormattedMessage id="communityEmoji.empty" defaultMessage="This community has no custom emoji yet." />
                )}
              </p>
              {canManage && (
                <Button variant="secondary" className="clip-corner-lg h-8 shrink-0 touch:h-11" onClick={pick} disabled={busy}>
                  {add.isPending ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
                  <FormattedMessage id="communityEmoji.uploadImages" defaultMessage="Upload images" />
                </Button>
              )}
            </div>
          </SettingsRow>
        )}

        {entries.map((entry) => (
          <EmojiRow
            key={entry.shortcode}
            entry={entry}
            canManage={editable}
            disabled={busy}
            onRename={handleRename}
            onRemove={handleRemove}
          />
        ))}
      </SettingsGroup>

      <input ref={pickRef} type="file" accept={ACCEPT} multiple hidden onChange={handleFiles} />
      {dialog}
    </div>
  );
}

function LoadingRows() {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex min-h-[3.25rem] items-center gap-3 px-4 py-2">
          <Skeleton className="size-8 shrink-0 rounded-md" />
          <Skeleton className="h-4 w-32" />
        </div>
      ))}
    </>
  );
}

const EmojiRow = memo(function EmojiRow({
  entry,
  canManage,
  disabled,
  onRename,
  onRemove,
}: {
  entry: EmojiEntry;
  canManage: boolean;
  disabled: boolean;
  onRename: (from: string, to: string) => Promise<boolean>;
  onRemove: (entry: EmojiEntry) => void;
}) {
  const intl = useIntl();
  const src = useDecryptedImage(entry.image, EMOJI_IMAGE_READ);
  const [draft, setDraft] = useState(entry.shortcode);
  useEffect(() => setDraft(entry.shortcode), [entry.shortcode]);
  const valid = isEmojiShortcode(draft);

  const commit = async () => {
    if (draft === entry.shortcode) return;
    if (!valid || !(await onRename(entry.shortcode, draft))) setDraft(entry.shortcode);
  };

  return (
    <div className="flex min-h-[3.25rem] min-w-0 items-center gap-3 px-4 py-2">
      <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-background">
        {src ? (
          <img src={src} alt={`:${entry.shortcode}:`} className="size-7 object-contain" decoding="async" />
        ) : (
          <Skeleton className="size-7 rounded" />
        )}
      </span>
      {canManage ? (
        <div className="field flex min-w-0 flex-1 items-center px-2 md:max-w-sm">
          <span className="text-sm text-muted-foreground">:</span>
          <Input
            variant="bare"
            value={draft}
            maxLength={32}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setDraft(entry.shortcode);
                e.currentTarget.blur();
              }
            }}
            aria-label={intl.formatMessage({ id: "communityEmoji.shortcodeLabel", defaultMessage: "Shortcode for :{shortcode}:" }, { shortcode: entry.shortcode })}
            aria-invalid={!valid}
            disabled={disabled}
            className="h-auto touch:h-auto min-w-0 flex-1 px-0 py-1.5 touch:py-2.5 text-sm md:text-sm"
          />
          <span className="text-sm text-muted-foreground">:</span>
        </div>
      ) : (
        <span className="min-w-0 flex-1 truncate text-sm">:{entry.shortcode}:</span>
      )}
      {canManage && (
        <Button
          size="icon"
          variant="ghost"
          className="ml-auto size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-destructive"
          onClick={() => onRemove(entry)}
          disabled={disabled}
          aria-label={intl.formatMessage({ id: "communityEmoji.removeLabel", defaultMessage: "Remove :{shortcode}:" }, { shortcode: entry.shortcode })}
        >
          <Trash2 className="size-4" />
        </Button>
      )}
    </div>
  );
});
