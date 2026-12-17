/**
 * The one set of base64 helpers. Decoding never runs a callback per character:
 * `Uint8Array.from(atob(s), fn)` took ~0.5 s of main thread per 4 MB image.
 */

/** Standard base64 (padding optional, ASCII whitespace ignored) to bytes. Throws on invalid input. */
export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (native) return native(data);
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Base64url, or standard base64, padded or not, to bytes. Throws on invalid input. */
export function base64urlToBytes(data: string): Uint8Array<ArrayBuffer> {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  return base64ToBytes(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
}

/** Bytes to standard, padded base64, in chunks (avoids arg-count limits on large inputs). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Bytes to unpadded base64url. */
export function bytesToBase64url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
