/**
 * The member's signer as the app holds it (`AppSigner` over an upstream), with the
 * upstream either the key itself or a NIP-46 bunker reached over an in-process
 * transport with a fixed latency per RPC (the real `Nip46Signer`, 4 in flight).
 */
import { NSecSigner, type NostrEvent, type NostrFilter, type NostrSigner } from "@nostrify/nostrify";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";

import { AppSigner } from "@/lib/AppSigner";
import { Nip46Signer } from "@/lib/nip46Signer";

export interface CountedSigner {
  signer: { decrypt(pk: string, ct: string): Promise<string> };
  /** Decrypts that reached the upstream (the key or the bunker): what a remote signer is asked. */
  upstream: { calls: number; ms: number };
  /** Make every upstream decrypt fail until set back. */
  failing: { on: boolean };
}

function counted(upstream: NostrSigner, me: string): CountedSigner {
  const stats = { calls: 0, ms: 0 };
  const failing = { on: false };
  const inner = upstream.nip44!;
  const wrapped: NostrSigner = {
    getPublicKey: () => upstream.getPublicKey(),
    signEvent: (t) => upstream.signEvent(t),
    nip44: {
      encrypt: (pk, pt) => inner.encrypt(pk, pt),
      decrypt: async (pk, ct) => {
        stats.calls++;
        const t = performance.now();
        try {
          if (failing.on) throw new Error("signer unavailable");
          return await inner.decrypt(pk, ct);
        } finally {
          stats.ms += performance.now() - t;
        }
      },
    },
  };
  const app = new AppSigner(wrapped, me);
  return { signer: { decrypt: (pk, ct) => app.nip44!.decrypt(pk, ct) }, upstream: stats, failing };
}

export function localSigner(sk: Uint8Array): CountedSigner {
  return counted(new NSecSigner(sk), getPublicKey(sk));
}

type RelayMsg = ["EVENT", string, NostrEvent];

/** A bunker holding `sk`, answering each RPC after `latencyMs` (the round trip through its relay). */
export function bunkerSigner(sk: Uint8Array, latencyMs: number): CountedSigner {
  const clientSk = generateSecretKey();
  const clientPk = getPublicKey(clientSk);
  const bunkerSk = generateSecretKey();
  const bunker = new NSecSigner(bunkerSk);
  const user = new NSecSigner(sk);
  const listeners = new Set<(e: NostrEvent) => void>();
  const transport = {
    req(_f: NostrFilter[], opts?: { signal?: AbortSignal }) {
      const queue: RelayMsg[] = [];
      let wake: (() => void) | undefined;
      const l = (e: NostrEvent) => {
        queue.push(["EVENT", "sub", e]);
        wake?.();
      };
      listeners.add(l);
      opts?.signal?.addEventListener("abort", () => listeners.delete(l), { once: true });
      return {
        async *[Symbol.asyncIterator](): AsyncGenerator<RelayMsg> {
          for (;;) {
            while (queue.length > 0) yield queue.shift()!;
            await new Promise<void>((r) => (wake = r));
          }
        },
      };
    },
    async event(event: NostrEvent) {
      void (async () => {
        const req = JSON.parse(await bunker.nip44.decrypt(clientPk, event.content)) as { id: string; method: string; params: string[] };
        await new Promise((r) => setTimeout(r, latencyMs));
        let result: string;
        if (req.method === "nip44_decrypt") result = await user.nip44.decrypt(req.params[0], req.params[1]);
        else if (req.method === "get_public_key") result = getPublicKey(sk);
        else result = "ack";
        const content = await bunker.nip44.encrypt(clientPk, JSON.stringify({ id: req.id, result }));
        const resp = finalizeEvent({ kind: 24133, content, created_at: Math.floor(Date.now() / 1000), tags: [["p", clientPk]] }, bunkerSk);
        for (const l of [...listeners]) l(resp);
      })();
    },
  };
  const remote = new Nip46Signer({ transport: transport as never, bunkerPubkey: getPublicKey(bunkerSk), clientSigner: new NSecSigner(clientSk) });
  return counted(remote as unknown as NostrSigner, getPublicKey(sk));
}
