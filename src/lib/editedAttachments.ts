import { emojiImetaUrls } from "@/concord/lib/emojiSet";

function imetaUrl(tag: readonly string[]): string | undefined {
  return tag.find((field) => field.startsWith("url "))?.slice(4);
}

/** A message's attachment `imeta` tags: every `imeta` but those describing a custom emoji (CORD-04 §11). */
export function attachmentImetas(tags: readonly string[][]): string[][] {
  const emoji = emojiImetaUrls(tags);
  return tags.filter((tag) => {
    if (tag[0] !== "imeta") return false;
    const url = imetaUrl(tag);
    return url !== undefined && !emoji.has(url);
  });
}

/** Says an edit leaves the message no attachments: naming none at all would keep them. */
const NO_ATTACHMENTS: readonly string[] = ["imeta"];

/** The tags by which an edit names `imetas` as the message's whole attachment set, empty included. */
export function attachmentSetTags(imetas: readonly string[][]): string[][] {
  return imetas.length > 0 ? [...imetas] : [[...NO_ATTACHMENTS]];
}

/** The attachment set an edit's tags name, as {@link attachmentSetTags} wrote it; empty when they name none. */
export function attachmentEditTags(tags: readonly string[][]): string[][] {
  const imetas = attachmentImetas(tags);
  if (imetas.length > 0) return imetas;
  return tags.some((tag) => tag.length === 1 && tag[0] === "imeta") ? attachmentSetTags([]) : [];
}

/**
 * A message's tags once an edit applies, for its attachments: an edit naming an
 * attachment set (`attachmentSetTags`) replaces the original's whole; one naming none
 * (a text-only edit, or a client that never tags them) keeps the original's.
 */
export function withEditedAttachments(original: readonly string[][], edit: readonly string[][]): string[][] {
  if (attachmentEditTags(edit).length === 0) return [...original];
  const before = new Set(attachmentImetas(original));
  return [...original.filter((tag) => !before.has(tag)), ...attachmentImetas(edit)];
}
