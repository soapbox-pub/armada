import { ImagePlus, ImageUp, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { AttachmentPreviewImage } from "@/components/chat/AttachmentTray";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useStableCallback } from "@/hooks/useStableCallback";
import { toast } from "@/hooks/useToast";
import { useUploadFile, useUploadPreflight } from "@/hooks/useUploadFile";
import { FormattedMessage, t, useIntl } from "@/i18n";
import { imetaTagFor, refusePickedSize, uploadAttachment } from "@/lib/attachmentUpload";
import { attachmentExpiration } from "@/lib/blossom";
import { encryptedUploadFailureReason, uploadFailureReason } from "@/lib/blossomPreflight";
import type { ImetaEntry } from "@/lib/imeta";
import { nowSecs } from "@/lib/relayClock";
import { cn } from "@/lib/utils";

/** An image uploaded for an edit. */
export interface EditedImage {
  url: string;
  /** Its whole `imeta`, decryption params included. */
  imeta: string[];
}

interface EditAttachmentsProps {
  /** The images the message has as edited so far. */
  images: readonly ImetaEntry[];
  /** Seal a new image as the message's own are (Concord, NIP-17). */
  encrypt: boolean;
  /** The message's NIP-40 deadline, which an edit keeps, so a new blob may go with it. */
  expiresAt: number | undefined;
  onAdd: (image: EditedImage) => void;
  onReplace: (url: string, image: EditedImage) => void;
  onRemove: (url: string) => void;
  onBusyChange: (busy: boolean) => void;
}

const tileButtonClass =
  "absolute right-1 flex size-7 items-center justify-center rounded-full bg-black/65 text-white shadow-sm hover:bg-black/80 disabled:opacity-50 touch:size-11";

/** The images of a message being edited, each with buttons to replace or remove it, and one to add more. */
export function EditAttachments({ images, encrypt, expiresAt, onAdd, onReplace, onRemove, onBusyChange }: EditAttachmentsProps) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const { mutateAsync: uploadFile } = useUploadFile();
  const preflight = useUploadPreflight();
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const addInputRef = useRef<HTMLInputElement | null>(null);
  const target = useRef<ImetaEntry | undefined>(undefined);
  /** The URL of the image being replaced, or `true` while adding. */
  const [uploading, setUploading] = useState<string | true | undefined>(undefined);
  const abort = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => abort.current?.abort(), []);

  /** Uploads one after another; a file that fails is toasted and the rest go on. */
  const upload = useStableCallback(async (picked: File[], replacing?: ImetaEntry) => {
    const files = picked.filter((file) => !refusePickedSize(file, encrypt));
    if (files.length === 0) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setUploading(replacing?.url ?? true);
    onBusyChange(true);
    for (const file of files) {
      try {
        const uploaded = await uploadAttachment(file, {
          encrypt,
          expiresAt: () => (expiresAt === undefined ? undefined : attachmentExpiration(Math.max(1, expiresAt - nowSecs()))),
          upload: uploadFile,
          preflight,
          pubkey: user?.pubkey,
          signal: controller.signal,
          spoiler: replacing?.spoiler,
        });
        if (controller.signal.aborted) return;
        if (!uploaded) continue;
        const image = { url: uploaded.url, imeta: imetaTagFor(uploaded.tags, uploaded.encryption) };
        if (replacing) onReplace(replacing.url, image);
        else onAdd(image);
      } catch (error) {
        if (controller.signal.aborted) return;
        toast({
          title: replacing
            ? t({ id: "editAttachments.failedTitle", defaultMessage: "Couldn't replace the image" })
            : t({ id: "chatComposer.uploadFailed", defaultMessage: "Upload failed" }),
          description: (encrypt ? encryptedUploadFailureReason(error) : uploadFailureReason(error))
            ?? t({ id: "editAttachments.failedDescription", defaultMessage: "The new image could not be uploaded." }),
          variant: "destructive",
        });
      }
    }
    abort.current = undefined;
    setUploading(undefined);
    onBusyChange(false);
  });

  const busy = uploading !== undefined;
  const replaceLabel = intl.formatMessage({ id: "editAttachments.replace", defaultMessage: "Replace image" });
  const removeLabel = intl.formatMessage({ id: "editAttachments.remove", defaultMessage: "Remove image" });
  const addLabel = intl.formatMessage({ id: "editAttachments.add", defaultMessage: "Add images" });
  const uploadingText = (
    <span className="sr-only">
      <FormattedMessage id="editAttachments.uploading" defaultMessage="Uploading the new image" />
    </span>
  );

  return (
    <>
      <ul
        aria-label={intl.formatMessage({ id: "editAttachments.label", defaultMessage: "Images" })}
        className="mt-1 flex flex-wrap gap-2"
      >
        {images.map((image) => (
          <li key={image.url} className="relative size-20 shrink-0 overflow-hidden rounded-md bg-secondary/60 touch:size-24">
            <AttachmentPreviewImage
              url={image.url}
              mime={image.mime ?? "image/*"}
              encryption={image.encryption}
              alt={image.alt}
            />
            {uploading === image.url && (
              <span role="status" className="absolute inset-0 flex items-center justify-center bg-black/45">
                <Loader2 className="size-5 animate-spin text-white" aria-hidden />
                {uploadingText}
              </span>
            )}
            <button
              type="button"
              aria-label={removeLabel}
              title={removeLabel}
              disabled={busy}
              onClick={() => onRemove(image.url)}
              className={cn(tileButtonClass, "top-1")}
            >
              <X className="size-4" />
            </button>
            <button
              type="button"
              aria-label={replaceLabel}
              title={replaceLabel}
              disabled={busy}
              onClick={() => {
                target.current = image;
                replaceInputRef.current?.click();
              }}
              className={cn(tileButtonClass, "bottom-1")}
            >
              <ImageUp className="size-4" />
            </button>
          </li>
        ))}
        <li className={cn("shrink-0", images.length > 0 ? "size-20 touch:size-24" : "size-8 touch:size-11")}>
          <button
            type="button"
            aria-label={addLabel}
            title={addLabel}
            disabled={busy}
            onClick={() => addInputRef.current?.click()}
            className="flex size-full items-center justify-center rounded-md bg-secondary/60 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50"
          >
            {uploading === true
              ? <Loader2 className="size-5 animate-spin" aria-hidden />
              : <ImagePlus className={images.length > 0 ? "size-5" : "size-4"} />}
          </button>
          {uploading === true && <span role="status">{uploadingText}</span>}
        </li>
      </ul>
      <input
        ref={replaceInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="edit-replace-image-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file && target.current) void upload([file], target.current);
        }}
      />
      <input
        ref={addInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        data-testid="edit-add-image-input"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void upload(files);
        }}
      />
    </>
  );
}
