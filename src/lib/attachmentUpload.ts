import { t } from "@/i18n";
import { toast } from "@/hooks/useToast";
import { MAX_ENCRYPTED_BYTES, deviceInputLimit, mimeOfPicked } from "@/lib/attachmentLimits";
import type { AudioMetadata } from "@/lib/audioMetadata";
import { computeWaveform } from "@/lib/audioWaveform";
import { describeRefusal, type PreflightRequest } from "@/lib/blossomPreflight";
import { encryptFileForUpload, encryptFileWithParams, MAX_DECRYPT_BYTES, primeAttachment } from "@/lib/encryptedMedia";
import { getImageMeta } from "@/lib/imageProbe";
import type { ImetaEncryption } from "@/lib/imeta";
import { mimeFromExt, modelFormat, modelMimeFromExt, type ModelFormat } from "@/lib/mediaUrls";
import { readAudioMetadata } from "@/lib/readAudioMetadata";
import { canDecodeImage, makeImageThumb, resizeImage } from "@/lib/resizeImage";
import { PICKED_IMAGE_HEAD_BYTES, sniffPickedImage, undecodableImageAsFile } from "@/lib/undecodableImage";
import { processVideo } from "@/lib/video/processVideo";
import { stripVideoMetadata } from "@/lib/video/stripMetadata";
import type { ProcessedVideo } from "@/lib/video/types";
import { extractWebxdcMeta } from "@/lib/webxdcMeta";
import { WEBXDC_MIME, isWebxdcMime } from "@/lib/webxdcMime";
import { mintTopicId } from "@/lib/webxdcRealtime";

import type { UploadRequest } from "@/hooks/useUploadFile";

function replaceExtension(filename: string, ext: string): string {
  const dot = filename.lastIndexOf(".");
  return (dot > 0 ? filename.slice(0, dot) : filename) + ext;
}

/** Largest 3D model parsed for a preview still; bigger ones can take the tab down. */
const MAX_MODEL_PREVIEW_BYTES = 150 * 1024 * 1024;

/** A still of a 3D model, for its imeta `image`/`thumb`. Undefined on any failure, or after 30s. */
async function renderModelStill(file: File, format: ModelFormat): Promise<Blob | undefined> {
  if (file.size > MAX_MODEL_PREVIEW_BYTES) return undefined;
  try {
    const { renderModelPreview } = await import("@/lib/modelRenderer");
    const render = file.arrayBuffer().then((data) => renderModelPreview(data, format));
    return await Promise.race([render, new Promise<undefined>((resolve) => setTimeout(resolve, 30_000, undefined))]);
  } catch {
    return undefined;
  }
}

function tooLarge(description: string): void {
  toast({ title: t({ id: "chatComposer.fileTooLarge", defaultMessage: "File too large" }), description, variant: "destructive" });
}

function refused(refusal: { status: number; reason?: string }): void {
  toast({ title: t({ id: "chatComposer.cantUpload", defaultMessage: "Can't upload this file" }), description: describeRefusal(refusal), variant: "destructive" });
}

function encryptedLimitMessage(bytes: number): string {
  return t(
    {
      id: "chatComposer.encryptedLimit",
      defaultMessage: "Encrypted attachments are limited to {size} MB on this device, since they are sealed and opened in memory.",
    },
    { size: Math.round(bytes / (1024 * 1024)) },
  );
}

/**
 * Refuse a picked file past the device's limit before reading it (content:// reads
 * buffer the whole file), with a toast. Only the device limit: the server decides the rest.
 */
export function refusePickedSize(source: { name: string; type: string; size?: number }, encrypt: boolean): boolean {
  const limit = deviceInputLimit(mimeOfPicked(source.name, source.type), encrypt);
  if (source.size === undefined || limit === undefined || source.size <= limit) return false;
  tooLarge(encryptedLimitMessage(limit));
  return true;
}

/** An attachment's NIP-92 `imeta`, with its decryption params in the Vector / 0xChat format. */
export function imetaTagFor(fileTags: readonly string[][], enc: (ImetaEncryption & { ox?: string }) | undefined): string[] {
  const fields = fileTags.map((tag) => `${tag[0]} ${tag[1]}`);
  if (enc) {
    fields.push(`encryption-algorithm ${enc.algorithm}`);
    fields.push(`decryption-key ${enc.key}`);
    fields.push(`decryption-nonce ${enc.nonce}`);
    // Absent on a forwarded attachment whose sender didn't include it.
    if (enc.ox) fields.push(`ox ${enc.ox}`);
  }
  return ["imeta", ...fields];
}

export interface AttachmentUploadOptions {
  /** Seal with AES-GCM before upload, the key riding in `imeta` (Concord, NIP-17). */
  encrypt: boolean;
  /** When an encrypted blob may be deleted (`X-Expiration`), asked once the file is ready. */
  expiresAt?: () => Promise<number | undefined> | number | undefined;
  upload: (request: UploadRequest) => Promise<string[][]>;
  preflight: (request: PreflightRequest, signal?: AbortSignal) => Promise<{ status: number; reason?: string } | null | undefined>;
  pubkey: string | undefined;
  signal: AbortSignal;
  spoiler?: boolean;
  on?: {
    /** A still to show while it works (an audio cover, a model's render); `undefined` withdraws the preview. */
    preview?: (still: Blob | undefined) => void;
    /** 0..1 while a video transcodes. */
    progress?: (progress: number) => void;
    uploading?: () => void;
  };
}

export interface UploadedAttachment {
  url: string;
  /** NIP-94 fields for the attachment's `imeta`, `url` first. */
  tags: string[][];
  encryption?: ImetaEncryption & { ox: string };
  audio?: AudioMetadata;
  /** Set when the file is audio: its decoded waveform, if one could be read. */
  waveform?: number[];
  isAudio: boolean;
}

/**
 * Process a picked file as an attachment and upload it: metadata stripped, images
 * resized with a thumb, videos transcoded with a poster, sealed when `encrypt`.
 * Undefined when aborted or refused (refusals are toasted); throws on an upload failure.
 */
export async function uploadAttachment(source: File, { encrypt, expiresAt, upload, preflight, pubkey, signal, spoiler, on = {} }: AttachmentUploadOptions): Promise<UploadedAttachment | undefined> {
  let file = source;
  // Browsers report "" for some containers (`.avi`), so fall back to the extension.
  // A 3D model's extension always wins: browsers report nothing or nonsense for them.
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const modelMime = modelMimeFromExt(ext);
  let mime = modelMime ?? (file.type || mimeFromExt(ext));
  // The reported type is a guess; an image's bytes are not. One labelled as
  // anything but media must still go through the metadata rules below.
  if (!modelMime && !/^(image|video|audio)\//.test(mime)) {
    const sniffed = sniffPickedImage(new Uint8Array(await file.slice(0, PICKED_IMAGE_HEAD_BYTES).arrayBuffer()));
    if (signal.aborted) return undefined;
    if (sniffed) {
      mime = sniffed;
      // Re-typed: resizeImage reads the file's own type.
      file = new File([file], file.name, { type: sniffed, lastModified: file.lastModified });
    }
  }
  // No decoder for it here (a camera RAW, TIFF, HEIC outside Safari): sent as a
  // file card with its metadata blanked, or not at all where that can't be done.
  if (mime.startsWith("image/") && !(await canDecodeImage(file, mime))) {
    const stripped = await undecodableImageAsFile(file);
    if (signal.aborted) return undefined;
    if (!stripped) {
      toast({
        title: t({ id: "chatComposer.cantUpload", defaultMessage: "Can't upload this file" }),
        description: t({
          id: "chatComposer.metadataNotRemovable",
          defaultMessage: "Armada can't remove the location and camera details from this image here, so it wasn't sent.",
        }),
        variant: "destructive",
      });
      return undefined;
    }
    file = stripped;
    mime = file.type;
    on.preview?.(undefined);
  }
  if (signal.aborted) return undefined;
  const model = modelFormat(mime);
  const isImage = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");
  const isAudio = mime.startsWith("audio/");
  const isMedia = isImage || isVideo || isAudio;

  const inputLimit = deviceInputLimit(mime, encrypt);
  if (inputLimit !== undefined && file.size > inputLimit) {
    tooLarge(encryptedLimitMessage(inputLimit));
    return undefined;
  }

  // BUD-06: ask the servers now for files processing can't shrink. Encryption
  // adds only a 16-byte tag.
  if (!isImage && !isVideo) {
    const refusal = await preflight(
      { size: file.size + (encrypt ? 16 : 0), type: mime },
      signal,
    );
    if (signal.aborted) return undefined;
    if (refusal) {
      refused(refusal);
      return undefined;
    }
  }

  // Re-typed so the upload's Content-Type and the encrypted path's `m` carry it.
  let uploadableFile = modelMime && file.type !== modelMime
    ? new File([file], file.name, { type: modelMime, lastModified: file.lastModified })
    : file;
  let resizedDim: string | undefined;
  let video: ProcessedVideo | undefined;
  let audio: AudioMetadata | undefined;
  let audioWaveform: Promise<number[] | undefined> | undefined;
  let modelStill: Blob | undefined;
  let imageThumb: File | undefined;

  if (isImage) {
    const resized = await resizeImage(file);
    uploadableFile = resized.file;
    resizedDim = resized.dimensions;
    imageThumb = await makeImageThumb(uploadableFile);
  } else if (isVideo) {
    // Never throws for media reasons (falls back to the original). Progress is
    // patched per whole percent to limit re-renders.
    let lastPercent = -1;
    video = await processVideo(file, {
      signal,
      onProgress: (progress) => {
        const percent = Math.floor(progress * 100);
        if (percent === lastPercent) return undefined;
        lastPercent = percent;
        on.progress?.(progress);
      },
    });
    // Also the original when processing couldn't help, location and all.
    const stripped = await stripVideoMetadata(video.file);
    if (signal.aborted) return undefined;
    if (!stripped) {
      toast({
        title: t({ id: "chatComposer.cantUpload", defaultMessage: "Can't upload this file" }),
        description: t({
          id: "chatComposer.videoMetadataNotRemovable",
          defaultMessage: "Armada can't remove the location and camera details from this video, so it wasn't sent.",
        }),
        variant: "destructive",
      });
      return undefined;
    }
    uploadableFile = stripped === video.file
      ? video.file
      : new File([stripped], video.file.name, { type: video.file.type, lastModified: video.file.lastModified });
  } else if (isAudio) {
    // Tags/cover shown on the card only (recipients read the same bytes); the
    // waveform decodes alongside the upload.
    audioWaveform = computeWaveform(file);
    audio = await readAudioMetadata(file);
    if (audio.cover && !signal.aborted) on.preview?.(audio.cover);
  } else if (model) {
    modelStill = await renderModelStill(file, model);
    if (modelStill && !signal.aborted) on.preview?.(modelStill);
  }

  if (signal.aborted) return undefined;
  // Sealing holds plaintext and ciphertext at once, so check the device limit
  // on the processed size.
  if (encrypt && uploadableFile.size > MAX_ENCRYPTED_BYTES) {
    tooLarge(
      isVideo
        ? `${encryptedLimitMessage(MAX_ENCRYPTED_BYTES)} This video couldn't be compressed under it.`
        : encryptedLimitMessage(MAX_ENCRYPTED_BYTES),
    );
    return undefined;
  }
  if (isImage || isVideo) {
    const refusal = await preflight(
      {
        size: uploadableFile.size + (encrypt ? 16 : 0),
        // The plaintext's: a server refusing octet-stream for ciphertext is sent this type (`uploadToServers`).
        type: uploadableFile.type || mime,
      },
      signal,
    );
    if (signal.aborted) return undefined;
    if (refusal) {
      refused(refusal);
      return undefined;
    }
  }
  on.uploading?.();

  // dim/blurhash from the PLAINTEXT, not the ciphertext.
  let dimTag = resizedDim ?? video?.dim;
  let blurhashTag: string | undefined = video?.blurhash;
  if (isImage) {
    const meta = await getImageMeta(uploadableFile);
    if (!dimTag && meta.dim) dimTag = meta.dim;
    blurhashTag = meta.blurhash || undefined;
  }
  const originalMime = uploadableFile.type || mime;

  // Poster frame, model still or image preview: a second blob, referenced as `image`/`thumb`.
  let posterFile = video?.poster
    ? new File([video.poster], replaceExtension(uploadableFile.name, ".jpg"), { type: "image/jpeg" })
    : modelStill
      ? new File([modelStill], replaceExtension(uploadableFile.name, ".png"), { type: "image/png" })
      : imageThumb;

  // The plaintext, kept to render the upload locally (see primeAttachment).
  const plainFile = uploadableFile;
  const plainPoster = posterFile;
  let encryption: (ImetaEncryption & { ox: string }) | undefined;
  if (encrypt) {
    const enc = await encryptFileForUpload(uploadableFile);
    uploadableFile = enc.file;
    encryption = { algorithm: "aes-gcm", key: enc.key, nonce: enc.nonce, ox: enc.originalHash };

    if (posterFile) {
      // NIP-17: a `thumb` uses the same key and nonce as its file.
      posterFile = (await encryptFileWithParams(posterFile, enc.key, enc.nonce)).file;
    }
  }

  const expiration = encrypt ? await expiresAt?.() : undefined;

  // Poster first: small, and its failure mustn't cost the file.
  let posterUrl: string | undefined;
  if (posterFile) {
    try {
      posterUrl = (await upload({ file: posterFile, signal, expiration, opaque: !!encryption }))[0][1];
    } catch {
      posterUrl = undefined;
    }
  }

  const tags = await upload({ file: uploadableFile, signal, expiration, opaque: !!encryption });
  const url = tags[0][1];
  // Under the inline-decrypt cap only: past it a render wouldn't download it either.
  if (plainFile.size <= MAX_DECRYPT_BYTES) primeAttachment(url, encryption, plainFile);
  if (posterUrl && plainPoster) primeAttachment(posterUrl, encryption, plainPoster);

  // Encrypted: server NIP-94 fields describe the ciphertext; restore the real `m`.
  // Likewise a model: servers type what they don't recognise as octet-stream.
  if ((encryption || modelMime) && originalMime) {
    const mTag = tags.find((t) => t[0] === "m");
    if (mTag) mTag[1] = originalMime;
    else tags.push(["m", originalMime]);
  }

  const hasTag = (name: string) => tags.some((t) => t[0] === name);
  if (isImage || isVideo) {
    // Ours wins: the server's `dim` describes the pre-transcode file or ciphertext.
    if (dimTag) {
      const dim = tags.find((t) => t[0] === "dim");
      if (dim) dim[1] = dimTag;
      else tags.push(["dim", dimTag]);
    }
    if (blurhashTag && !hasTag("blurhash")) tags.push(["blurhash", blurhashTag]);
  }
  if (video?.duration && !hasTag("duration")) tags.push(["duration", String(video.duration)]);
  if (posterUrl && imageThumb) {
    // An image's own preview is only its `thumb`; `image` would read as a poster.
    tags.push(["thumb", posterUrl]);
  } else if (posterUrl) {
    // NIP-94 defines both; clients differ on which they read.
    tags.push(["image", posterUrl], ["thumb", posterUrl]);
  }
  if (!isMedia) {
    // Download cards need the filename and plaintext size (the server's describes ciphertext).
    if (file.name && !hasTag("name")) tags.push(["name", file.name]);
    const sizeTag = tags.find((t) => t[0] === "size");
    if (sizeTag) sizeTag[1] = String(file.size);
    else tags.push(["size", String(file.size)]);
  } else if (isVideo && file.name && !hasTag("name")) {
    // Non-inline containers (AVI/FLV/WMV) render as download cards; `size` is left
    // to the server since a transcode changed it.
    tags.push(["name", file.name]);
  }

  // Browsers report no type for `.xdc`: force `m`, mint a session, and read the
  // manifest title so it renders as a launchable card.
  if (isWebxdcMime(originalMime) || /\.xdc$/i.test(file.name)) {
    const mTag = tags.find((t) => t[0] === "m");
    if (mTag) mTag[1] = WEBXDC_MIME;
    else tags.push(["m", WEBXDC_MIME]);
    const topic = mintTopicId(file.name, pubkey ?? "");
    tags.push(["webxdc-topic", topic], ["webxdc", topic]);
    try {
      const meta = await extractWebxdcMeta(file);
      if (meta.name) tags.push(["summary", meta.name]);
    } catch {
      // Unreadable archive — leave it as a plain attachment.
    }
  }

  const waveform = await audioWaveform;
  if (signal.aborted) return undefined;

  if (spoiler && (isImage || isVideo)) tags.push(["content-warning", "spoiler"]);

  return { url, tags, encryption, audio, waveform, isAudio };
}
