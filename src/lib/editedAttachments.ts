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

/**
 * A message's tags once an edit applies, for its attachments: an edit naming any
 * attachment names the whole set, which replaces the original's; one naming none
 * (a text-only edit, or a client that never tags them) keeps the original's.
 */
export function withEditedAttachments(original: readonly string[][], edit: readonly string[][]): string[][] {
  const next = attachmentImetas(edit);
  if (next.length === 0) return [...original];
  const before = new Set(attachmentImetas(original));
  return [...original.filter((tag) => !before.has(tag)), ...next];
}
