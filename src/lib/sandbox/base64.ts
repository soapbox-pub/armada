import { bytesToBase64 } from "@/lib/base64";

export { bytesToBase64 };

/** Encode a UTF-8 string to base64. */
export function utf8ToBase64(str: string): string {
  return bytesToBase64(new TextEncoder().encode(str));
}
