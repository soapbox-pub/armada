/** A peer's NIP-17 inbox as discovery found it. */
export interface PeerInbox {
  /** Their kind-10050 relays; empty when no list was found or theirs names none. */
  relays: string[];
  /**
   * Whether `relays` is an answer. False when no list turned up while a relay asked didn't
   * answer, since the list may be on that relay.
   */
  confirmed: boolean;
  /**
   * The peer's NIP-65 write relays, not dialed because they're a stranger: where their list
   * most likely is, so "no list" isn't an answer until a send reads them
   * (`readPeerInboxAnonymously`).
   */
  unasked?: string[];
  /**
   * Where else they read (their NIP-65 relays), set only when no inbox was found. NIP-17
   * sends to the kind 10050 alone, so this is used only for a message sent anyway.
   */
  fallback?: string[];
}

/** No list was found, and every place it could be was asked. */
export function confirmedWithoutInbox(inbox: PeerInbox | undefined): boolean {
  return !!inbox && inbox.confirmed && inbox.relays.length === 0 && !inbox.unasked?.length;
}
