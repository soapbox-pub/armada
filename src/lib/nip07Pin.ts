/**
 * A NIP-07 provider pinned to one account. Din's and Tenna's `window.nostr`
 * (and their service workers' `self.nostr`) add `connect()`, which asks the
 * user for an account and resolves with a signer for it, `getSigner(pubkey)`,
 * a signer that keeps acting as that account whatever account the provider
 * switches to, and `disconnect(pubkey)`, which gives it back; elsewhere the
 * provider IS the account, and is used only while it still answers as it.
 *
 * Worker-safe: no DOM, no React.
 */

import { t } from "@/i18n/intl";

export interface Nip07Crypto {
  encrypt(pubkey: string, plaintext: string): Promise<string>;
  decrypt(pubkey: string, ciphertext: string): Promise<string>;
}

export interface Nip07Provider {
  getPublicKey(): Promise<string>;
  signEvent(event: unknown): Promise<unknown>;
  getRelays?(): Promise<unknown>;
  nip04?: Nip07Crypto;
  nip44?: Nip07Crypto;
  signPsbt?(psbtHex: string): Promise<string>;
  /** Din, Tenna: ask the user for an account; resolves with a signer for it, whose `getPublicKey()` never asks. */
  connect?(): Promise<Nip07Provider>;
  /** Din, Tenna: a signer that always acts as `pubkey`; rejects `NotFoundError` if the site doesn't hold it. */
  getSigner?(pubkey: string): Promise<Nip07Provider>;
  /** Din, Tenna: the site stops holding `pubkey`. Never asks; resolves whether it held it or not. */
  disconnect?(pubkey: string): Promise<void>;
}

/** The global provider, if one has been injected. */
export function globalNip07(): Nip07Provider | undefined {
  const nostr = (globalThis as { nostr?: unknown }).nostr;
  return nostr && typeof nostr === "object" ? nostr as Nip07Provider : undefined;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "NotFoundError";
}

/**
 * Din's and Tenna's providers reject with `NotAllowedError` when the user (or
 * what they remembered) said no, or when the provider won't ask right now.
 */
export function isNip07Refusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "NotAllowedError";
}

/** The provider answers as an account other than the login's. */
export function differentAccountError(): DOMException {
  return new DOMException(
    t({ id: "nip07.differentAccount", defaultMessage: "Your signer extension is on a different account than the one you're logged in with. Switch it back, then try again." }),
    "NotFoundError",
  );
}

/**
 * Resolve `nostr` to a provider acting as `pubkey`. `getSigner` is preferred;
 * where the site doesn't hold the account (or there is no `getSigner`), the
 * provider itself is used only if its own account is `pubkey`, never as
 * another account. Rejects otherwise.
 */
export async function pinNip07(nostr: Nip07Provider, pubkey: string): Promise<Nip07Provider> {
  if (typeof nostr.getSigner === "function") {
    try {
      const pinned = await nostr.getSigner(pubkey);
      if (pinned && typeof pinned === "object") return pinned;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  const current = await nostr.getPublicKey();
  if (current !== pubkey) throw differentAccountError();
  return nostr;
}

/** Whether `nostr` has Din's pinned signers, so a pin survives an account switch. */
export function canPinNip07(nostr: Nip07Provider | undefined): boolean {
  return typeof nostr?.getSigner === "function";
}

/** How long signing out waits for the provider to take an account back. */
const RELEASE_TIMEOUT_MS = 1_000;

/**
 * Give an extension login's account back to the provider, where it can take
 * it (`disconnect`), so the site no longer holds it there either. Best-effort
 * and bounded: signing out goes on whatever the provider does.
 */
export async function releaseNip07(pubkey: string): Promise<void> {
  const nostr = globalNip07();
  if (typeof nostr?.disconnect !== "function") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      nostr.disconnect(pubkey),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, RELEASE_TIMEOUT_MS); }),
    ]);
  } catch (error) {
    console.warn("The extension didn't take the account back:", error);
  } finally {
    clearTimeout(timer);
  }
}
