/**
 * A custom emoji `:shortcode:` in text, its name captured. NIP-30 allows letters, digits,
 * `_` and `-`; `~` is read too, since packs in use number same-named emoji `boom~1`.
 * For reading and re-sending only: names made here stay within NIP-30.
 */
export const CUSTOM_EMOJI_PATTERN = ":([a-zA-Z0-9_~-]+):";

/** Every shortcode in a text. Only for `matchAll`, which leaves a shared regex's `lastIndex` alone. */
export const CUSTOM_EMOJI_REGEX = new RegExp(CUSTOM_EMOJI_PATTERN, "g");
