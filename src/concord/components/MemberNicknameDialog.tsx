import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { ImagePlus, Loader2, Tag, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ImageCropDialog } from "@/components/ImageCropDialog";
import { UserAvatar } from "@/components/UserAvatar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useAuthor } from "@/hooks/useAuthor";
import { useUploadFile } from "@/hooks/useUploadFile";
import { encryptFileForUpload, primeAttachment } from "@/lib/encryptedMedia";
import { getDisplayName } from "@/lib/getDisplayName";
import { Dialog, ChromeDialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  cleanNickname,
  COMMUNITY_PICTURE_MAX_BYTES,
  communityPictureTags,
  NICKNAME_MAX_CHARS,
  readCommunityPicture,
  samePicture,
  type CommunityPicture,
} from "@/concord/lib/guestbook";
import { COMMUNITY_ICON_EDGE } from "@/concord/lib/image";
import { common, FormattedMessage, useIntl } from "@/i18n";

/**
 * Set the Nickname a member goes by in this Community and the picture riding it
 * (CORD-04 §10); an empty name clears it. A moderator may only remove another's picture.
 */
export function MemberNicknameDialog({
  open,
  self,
  pubkey,
  initial,
  initialPicture,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  /** Whether the member is the one setting it. */
  self: boolean;
  pubkey: string;
  initial: string;
  initialPicture?: CommunityPicture;
  onOpenChange: (open: boolean) => void;
  /** `picture` null clears it. */
  onSubmit: (nick: string, picture: CommunityPicture | null) => Promise<void>;
}) {
  const intl = useIntl();
  const name = getDisplayName(useAuthor(pubkey).data?.metadata, pubkey);
  const [value, setValue] = useState(initial);
  const [picture, setPicture] = useState<CommunityPicture | null>(initialPicture ?? null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const { mutateAsync: uploadFile } = useUploadFile();
  // By its tags: every Guestbook fold hands over a fresh object for the same picture.
  const initialPictureKey = JSON.stringify(initialPicture?.tags ?? null);
  const initialPictureRef = useRef(initialPicture);
  initialPictureRef.current = initialPicture;
  useEffect(() => {
    if (open) {
      setValue(initial);
      setPicture(initialPictureRef.current ?? null);
      setError(null);
    }
  }, [open, initial, initialPictureKey]);

  const clean = cleanNickname(value);
  const unchanged = clean === initial.trim() && samePicture(picture ?? undefined, initialPicture);

  const upload = async (blob: Blob) => {
    if (blob.size > COMMUNITY_PICTURE_MAX_BYTES) {
      setError(intl.formatMessage({ id: "memberNicknameDialog.pictureTooLarge", defaultMessage: "That picture is too large. Pick a smaller one." }));
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const mime = blob.type || "image/png";
      const plain = new File([blob], "picture", { type: mime });
      const enc = await encryptFileForUpload(plain);
      const x = bytesToHex(sha256(new Uint8Array(await enc.file.arrayBuffer())));
      const tags = await uploadFile(enc.file);
      const url = tags[0][1];
      const fallbacks = tags.filter((t) => t[0] === "fallback").map((t) => t[1]);
      const next = readCommunityPicture(communityPictureTags({ url, mime, x, ox: enc.originalHash, key: enc.key, nonce: enc.nonce, fallbacks }));
      if (!next) throw new Error(intl.formatMessage({ id: "memberNicknameDialog.pictureFailed", defaultMessage: "The picture couldn't be uploaded." }));
      // Shown from the bytes in hand rather than fetched back.
      if (next.imeta.encryption) primeAttachment(url, next.imeta.encryption, plain);
      setPicture(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ChromeDialogContent title={intl.formatMessage({ id: "memberNicknameDialog.title", defaultMessage: "Community profile" })}>
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-12 items-center justify-center clip-corner-lg bg-primary/15 text-primary">
            <Tag className="size-6" />
          </div>
          <h2 className="chrome-dialog-title font-mono font-bold lowercase tracking-tight text-foreground">
            <FormattedMessage id="memberNicknameDialog.heading" defaultMessage="community profile" />
          </h2>
          <p className="text-sm text-muted-foreground">
            {self
              ? <FormattedMessage id="memberNicknameDialog.selfDescription" defaultMessage="How you appear in this community. Leave them empty to go by your profile." />
              : <FormattedMessage id="memberNicknameDialog.otherDescription" defaultMessage="How {name} appears in this community. Leave them empty to clear them." values={{ name }} />}
          </p>
        </div>

        <form
          className="mt-6 space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (clean === undefined || unchanged) {
              onOpenChange(false);
              return;
            }
            setSaving(true);
            setError(null);
            onSubmit(clean, picture)
              .then(() => onOpenChange(false))
              .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
              .finally(() => setSaving(false));
          }}
        >
          <div className="space-y-1.5">
            <Label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <FormattedMessage id="memberNicknameDialog.pictureLabel" defaultMessage="Picture" />
            </Label>
            <div className="flex items-center gap-3">
              {picture ? (
                <Avatar className="size-16">
                  <AvatarImage src={picture.url} imeta={picture.imeta} maxBytes={COMMUNITY_PICTURE_MAX_BYTES} alt="" />
                  <AvatarFallback className="bg-primary/20" />
                </Avatar>
              ) : (
                <UserAvatar pubkey={pubkey} scoped={false} className="size-16" aria-hidden />
              )}
              <div className="flex flex-wrap gap-2">
                {self && (
                  <Button type="button" variant="secondary" size="sm" className="clip-corner-lg" disabled={uploading || saving} onClick={() => pickRef.current?.click()}>
                    {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
                    {picture
                      ? <FormattedMessage id="memberNicknameDialog.changePicture" defaultMessage="Change" />
                      : <FormattedMessage id="memberNicknameDialog.uploadPicture" defaultMessage="Upload" />}
                  </Button>
                )}
                {picture && (
                  <Button type="button" variant="ghost" size="sm" className="clip-corner-lg" disabled={uploading || saving} onClick={() => setPicture(null)}>
                    <Trash2 className="size-4" />
                    <FormattedMessage {...common.remove} />
                  </Button>
                )}
              </div>
            </div>
            {!self && !picture && (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage id="memberNicknameDialog.noPicture" defaultMessage="No community picture; their profile picture shows." />
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="member-nickname" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <FormattedMessage id="memberNicknameDialog.label" defaultMessage="Nickname" />
            </Label>
            <Input
              id="member-nickname"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={name}
              autoComplete="off"
              autoFocus
              maxLength={NICKNAME_MAX_CHARS * 2}
            />
            {clean === undefined && (
              <p className="text-xs text-destructive">
                <FormattedMessage id="memberNicknameDialog.invalid" defaultMessage="At most {max} characters, with no line breaks." values={{ max: NICKNAME_MAX_CHARS }} />
              </p>
            )}
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <Button type="button" variant="ghost" className="flex-1 clip-corner-lg" onClick={() => onOpenChange(false)}>
              <FormattedMessage {...common.cancel} />
            </Button>
            <Button type="submit" className="flex-1 clip-corner-lg" disabled={clean === undefined || unchanged || saving || uploading}>
              <FormattedMessage {...common.save} />
            </Button>
          </div>
        </form>

        <input
          ref={pickRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) setCropSrc(URL.createObjectURL(file));
          }}
        />
        {cropSrc && (
          <ImageCropDialog
            open
            imageSrc={cropSrc}
            aspect={1}
            maxEdge={COMMUNITY_ICON_EDGE}
            onCancel={() => {
              URL.revokeObjectURL(cropSrc);
              setCropSrc(null);
            }}
            onCrop={(blob) => {
              URL.revokeObjectURL(cropSrc);
              setCropSrc(null);
              void upload(blob);
            }}
          />
        )}
      </ChromeDialogContent>
    </Dialog>
  );
}
