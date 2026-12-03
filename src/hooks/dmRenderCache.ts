/**
 * Synchronous in-memory memo of decrypted DM plaintext by event id — an L1 in
 * front of the signer's persistent decrypt cache (`AppSigner`), so threads can
 * paint decrypted rows on the first frame. Cleared on reload/logout.
 */
import { BoundedMap } from "@/lib/boundedMap";

/**
 * Past 4096, or 4M characters (one DM can be a long paste), the least recently used go;
 * a miss decrypts again through the signer's cache.
 */
const plaintextById = new BoundedMap<string, string>({
  name: "dm:plaintext",
  max: 4096,
  maxSize: 4_000_000,
  sizeOf: (text) => 64 + text.length,
});

function remember(id: string, plaintext: string): void {
  plaintextById.set(id, plaintext);
}

/** In-flight decrypts, so concurrent requests for one event share a decrypt. */
const inflightById = new Map<string, Promise<string>>();

/** A signer's decrypt function: `(counterparty, ciphertext) => plaintext`. */
export type DecryptFn = (counterparty: string, ciphertext: string) => Promise<string>;

export function getRenderedPlaintext(id: string): string | undefined {
  return plaintextById.get(id);
}

export function hasRenderedPlaintext(id: string): boolean {
  return plaintextById.has(id);
}

/** Seed the memo (e.g. for a message we just composed/sent). */
export function setRenderedPlaintext(id: string, plaintext: string): void {
  remember(id, plaintext);
}

/**
 * Decrypt an event's content via the synchronous memo first; on a miss, decrypt
 * (hitting the persistent cache) and memoize. Not serialized; concurrent misses
 * for one id share a decrypt.
 */
export async function decryptCached(
  counterparty: string,
  event: { id: string; content: string },
  decrypt: DecryptFn,
): Promise<string> {
  const cached = plaintextById.get(event.id);
  if (cached !== undefined) return cached;

  const existing = inflightById.get(event.id);
  if (existing) return existing;

  const pending = decrypt(counterparty, event.content)
    .then((plaintext) => {
      remember(event.id, plaintext);
      return plaintext;
    })
    .finally(() => {
      inflightById.delete(event.id);
    });

  inflightById.set(event.id, pending);
  return pending;
}

/** Drop the render memo (logout/identity switch); the signer's persistent cache is handled separately. */
/** Drop one message's plaintext (removed from this device). */
export function forgetRenderedPlaintext(id: string): void {
  plaintextById.delete(id);
  inflightById.delete(id);
}

export function clearRenderedPlaintext(): void {
  plaintextById.clear();
  inflightById.clear();
}
