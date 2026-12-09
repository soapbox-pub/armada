import type { NostrEvent } from "@nostrify/nostrify";

/**
 * The NIP-42 handshake a relay connection has under way or finished, if it was ever
 * challenged. NRelay1 keeps it as `authPromise` and re-sends an `auth-required` EVENT once it
 * settles; the reference resets on reopen (NostrProvider's `watchSocketReopen`).
 */
export function relayAuthHandshake(relay: object): Promise<void> | undefined {
  return (relay as { authPromise?: Promise<void> }).authPromise;
}

/** Resolves when `handshake` settles, either way, or rejects on abort. */
export function settledOrAborted(handshake: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    void handshake.then(
      () => { signal.removeEventListener("abort", onAbort); resolve(); },
      () => { signal.removeEventListener("abort", onAbort); resolve(); },
    );
  });
}

/**
 * Publish once `relay`'s NIP-42 handshake has settled, so a wrap the relay wanted AUTH for is
 * asked about after the signer answered. A relay never challenged gets `windowMs`.
 */
export async function publishAfterAuth(
  relay: { event(event: NostrEvent, opts: { signal: AbortSignal }): Promise<void> },
  event: NostrEvent,
  signal: AbortSignal,
  windowMs: number,
): Promise<void> {
  const handshake = relayAuthHandshake(relay);
  if (!handshake) return relay.event(event, { signal: AbortSignal.any([signal, AbortSignal.timeout(windowMs)]) });
  await settledOrAborted(handshake, signal);
  return relay.event(event, { signal });
}
