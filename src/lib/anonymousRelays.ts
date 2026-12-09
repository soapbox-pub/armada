import { VerifiedRelay } from "@/lib/verifiedRelay";

/**
 * Short-lived connections that answer no NIP-42 challenge, for reading what a relay serves
 * anyone (a stranger's kind 10050) without telling it who is asking. Separate from the pool,
 * whose sockets AUTH as the account. Close when done.
 */
export interface AnonymousRelays {
  relay(url: string): VerifiedRelay;
  close(): Promise<void>;
}

export function anonymousRelays(): AnonymousRelays {
  const open = new Map<string, VerifiedRelay>();
  return {
    relay(url) {
      let relay = open.get(url);
      if (!relay) {
        relay = new VerifiedRelay(url, { backoff: false });
        open.set(url, relay);
      }
      return relay;
    },
    async close() {
      const relays = [...open.values()];
      open.clear();
      await Promise.all(relays.map((relay) => relay.close().catch(() => undefined)));
    },
  };
}
