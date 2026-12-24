import { ImageUp, Loader2 } from "lucide-react";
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
import type { ImetaEncryption, ImetaEntry } from "@/lib/imeta";
import { nowSecs } from "@/lib/relayClock";

/** An image the edit puts in place of one of the message's. */
export interface ReplacedImage {
  url: string;
  mime: string;
  encryption?: ImetaEncryption;
  /** Its whole `imeta`, decryption params included. */
  imeta: string[];
}

interface EditAttachmentsProps {
  /** The message's image attachments, as its `imeta` describes them. */
  images: readonly ImetaEntry[];
  /** Seal the new image as the message's own are (Concord, NIP-17). */
  encrypt: boolean;
  /** The message's NIP-40 deadline, which an edit keeps, so the new blob may go with it. */
  expiresAt: number | undefined;
  replaced: ReadonlyMap<string, ReplacedImage>;
  onReplace: (originalUrl: string, image: ReplacedImage) => void;
  onBusyChange: (busy: boolean) => void;
}

/** The images of a message being edited, each with a button that uploads a new one in its place. */
export function EditAttachments({ images, encrypt, expiresAt, replaced, onReplace, onBusyChange }: EditAttachmentsProps) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const { mutateAsync: uploadFile } = useUploadFile();
  const preflight = useUploadPreflight();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const target = useRef<ImetaEntry | undefined>(undefined);
  const [uploading, setUploading] = useState<string | undefined>(undefined);
  const abort = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => abort.current?.abort(), []);

  const replace = useStableCallback(async (original: ImetaEntry, file: File) => {
    if (refusePickedSize(file, encrypt)) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setUploading(original.url);
    onBusyChange(true);
    try {
      const uploaded = await uploadAttachment(file, {
        encrypt,
        expiresAt: () => (expiresAt === undefined ? undefined : attachmentExpiration(Math.max(1, expiresAt - nowSecs()))),
        upload: uploadFile,
        preflight,
        pubkey: user?.pubkey,
        signal: controller.signal,
        spoiler: original.spoiler,
      });
      if (!uploaded || controller.signal.aborted) return;
      const mime = uploaded.tags.find(([name]) => name === "m")?.[1] ?? file.type;
      onReplace(original.url, {
        url: uploaded.url,
        mime,
        encryption: uploaded.encryption,
        imeta: imetaTagFor(uploaded.tags, uploaded.encryption),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      toast({
        title: t({ id: "editAttachments.failedTitle", defaultMessage: "Couldn't replace the image" }),
        description: (encrypt ? encryptedUploadFailureReason(error) : uploadFailureReason(error))
          ?? t({ id: "editAttachments.failedDescription", defaultMessage: "The new image could not be uploaded." }),
        variant: "destructive",
      });
    } finally {
      if (abort.current === controller) {
        abort.current = undefined;
        setUploading(undefined);
        onBusyChange(false);
      }
    }
  });

  const label = intl.formatMessage({ id: "editAttachments.replace", defaultMessage: "Replace image" });

  return (
    <>
      <ul
        aria-label={intl.formatMessage({ id: "editAttachments.label", defaultMessage: "Images" })}
        className="mt-1 flex flex-wrap gap-2"
      >
        {images.map((image) => {
          const shown = replaced.get(image.url);
          const busy = uploading === image.url;
          return (
            <li key={image.url} className="relative size-20 shrink-0 overflow-hidden rounded-md bg-secondary/60 touch:size-24">
              <AttachmentPreviewImage
                url={shown?.url ?? image.url}
                mime={shown?.mime ?? image.mime ?? "image/*"}
                encryption={shown ? shown.encryption : image.encryption}
                alt={shown ? undefined : image.alt}
              />
              {busy && (
                <span role="status" className="absolute inset-0 flex items-center justify-center bg-black/45">
                  <Loader2 className="size-5 animate-spin text-white" aria-hidden />
                  <span className="sr-only">
                    <FormattedMessage id="editAttachments.uploading" defaultMessage="Uploading the new image" />
                  </span>
                </span>
              )}
              <button
                type="button"
                aria-label={label}
                title={label}
                disabled={uploading !== undefined}
                onClick={() => {
                  target.current = image;
                  inputRef.current?.click();
                }}
                className="absolute bottom-1 right-1 flex size-7 items-center justify-center rounded-full bg-black/65 text-white shadow-sm hover:bg-black/80 disabled:opacity-50 touch:size-11"
              >
                <ImageUp className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="edit-replace-image-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          const original = target.current;
          if (file && original) void replace(original, file);
        }}
      />
    </>
  );
}
