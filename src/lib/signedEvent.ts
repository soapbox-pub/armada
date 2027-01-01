import { verifyEvent, type Event as NostrToolsEvent } from "nostr-tools/pure";

import type { NostrEvent } from "@nostrify/nostrify";
import { t } from "@/i18n/intl";

/**
 * Check what a signer handed back before it leaves this device: signed by
 * `pubkey` (a NIP-07 extension or a bunker may be on another account), of the
 * kind asked for, with an id and signature that verify. Returns the event.
 */
export function assertSignedBy(event: NostrEvent, pubkey: string, kind?: number): NostrEvent {
  if (!event || event.pubkey !== pubkey) {
    throw new Error(t({ id: "signedEvent.differentAccount", defaultMessage: "The signer returned a different account" }));
  }
  // Verified as a fresh object: nostr-tools caches a verdict on the event, which a spread copies.
  const { id, pubkey: author, created_at, kind: k, tags, content, sig } = event;
  if ((kind !== undefined && k !== kind) || !verifyEvent({ id, pubkey: author, created_at, kind: k, tags, content, sig } as NostrToolsEvent)) {
    throw new Error(t({ id: "signedEvent.invalid", defaultMessage: "The signer returned an event that doesn't verify" }));
  }
  return event;
}

/** Sign `template` and {@link assertSignedBy} the result. */
export async function signAs(
  signer: { signEvent(template: Omit<NostrEvent, "id" | "pubkey" | "sig">): Promise<NostrEvent> },
  pubkey: string,
  template: Omit<NostrEvent, "id" | "pubkey" | "sig">,
): Promise<NostrEvent> {
  return assertSignedBy(await signer.signEvent(template), pubkey, template.kind);
}
