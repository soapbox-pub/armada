import { NSecSigner } from "@nostrify/nostrify";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/nativeNotifications", () => ({ nativeDmCoverage: async () => new Map() }));

import { clearDm17SessionState, openLiveDm17Wraps, retryStuckDm17Wraps } from "@/hooks/useDm17";
import { __resetDecryptConsentForTests, setDecryptConsent } from "@/lib/decryptConsent";
import { bufferLiveDmWraps, queryDm17Thread, readDm17SeenWrapIds } from "@/lib/nip17/dm17Store";
import { buildDmRumor, dmChatTags, KIND_DM_CHAT, sealDmRumor, wrapDmSeal } from "@/lib/nip17/protocol";
import { noteSignerAnswered } from "@/lib/signerAnswers";
import { resetStuckWraps, signerMayAnswerLater, stuckWrapsFor, waitsOnSigner } from "@/lib/nip17/stuckWraps";

/**
 * A remote signer that went away gives no plaintext for a DM. That is not an answer
 * about the wrap: it must stay unseen, be counted as waiting on the signer, and open on
 * a retry once the signer is back, without logging out.
 */

/** A bunker whose connection can drop: while `down`, every decrypt times out. */
function flakySigner(sk: Uint8Array) {
  const inner = new NSecSigner(sk);
  const state = { down: true, asked: 0 };
  const signer = {
    getPublicKey: () => inner.getPublicKey(),
    signEvent: inner.signEvent.bind(inner),
    nip44: {
      encrypt: inner.nip44.encrypt.bind(inner.nip44),
      decrypt: async (pk: string, ciphertext: string) => {
        state.asked++;
        if (state.down) throw new Error("NIP-46 nip44_decrypt timed out after 90000ms");
        return inner.nip44.decrypt(pk, ciphertext);
      },
    },
  };
  return { signer, state };
}

afterEach(() => {
  resetStuckWraps();
  clearDm17SessionState();
  __resetDecryptConsentForTests();
});

describe("DM wraps stuck on an unreachable signer", () => {
  it("are kept unseen, counted, and opened by a retry once the signer is back", async () => {
    setDecryptConsent("allowed");
    const sk = generateSecretKey();
    const self = getPublicKey(sk);
    const sender = new NSecSigner(generateSecretKey());
    const senderPk = await sender.getPublicKey();
    const { signer, state } = flakySigner(sk);
    const ctx = { nostr: {} as never, signer: signer as never, self, method: "bunker", relays: [] };

    const rumor = buildDmRumor({ kind: KIND_DM_CHAT, content: "while the signer was away", tags: dmChatTags([self]), pubkey: senderPk, createdAt: Math.floor(Date.now() / 1000) });
    const wrap = await wrapDmSeal(await sealDmRumor(rumor, self, sender), self);
    bufferLiveDmWraps([wrap], { live: true });
    await openLiveDm17Wraps(ctx, { interactive: true });

    expect(stuckWrapsFor(self).map((w) => w.id)).toEqual([wrap.id]);
    expect(await readDm17SeenWrapIds(self)).not.toContain(wrap.id);
    // A background pass doesn't put it to a signer that hasn't answered anything since.
    expect(waitsOnSigner(self, wrap.id)).toBe(true);

    // The signer reconnects; a retry asks again and the message lands.
    state.down = false;
    await expect(retryStuckDm17Wraps(ctx)).resolves.toBe(0);
    expect(stuckWrapsFor(self)).toEqual([]);
    const thread = await queryDm17Thread(self, [senderPk], { limit: 10 });
    expect(thread.map((m) => m.content)).toContain("while the signer was away");
  }, 30_000);

  it("stay stuck when the retry still gets nothing, and wait for the signer to answer again", async () => {
    setDecryptConsent("allowed");
    const sk = generateSecretKey();
    const self = getPublicKey(sk);
    const sender = new NSecSigner(generateSecretKey());
    const { signer, state } = flakySigner(sk);
    const ctx = { nostr: {} as never, signer: signer as never, self, method: "bunker", relays: [] };
    const rumor = buildDmRumor({ kind: KIND_DM_CHAT, content: "x", tags: dmChatTags([self]), pubkey: await sender.getPublicKey(), createdAt: Math.floor(Date.now() / 1000) });
    const wrap = await wrapDmSeal(await sealDmRumor(rumor, self, sender), self);
    bufferLiveDmWraps([wrap], { live: true });
    await openLiveDm17Wraps(ctx, { interactive: true });

    const before = state.asked;
    await expect(retryStuckDm17Wraps(ctx)).resolves.toBe(1);
    expect(state.asked).toBeGreaterThan(before);
    expect(waitsOnSigner(self, wrap.id)).toBe(true);
    noteSignerAnswered(Date.now() + 1);
    expect(waitsOnSigner(self, wrap.id)).toBe(false);
  }, 30_000);

  it("are only what a signer elsewhere could still answer", () => {
    const timeout = new Error("NIP-46 nip44_decrypt timed out after 90000ms");
    expect(signerMayAnswerLater("bunker", timeout)).toBe(true);
    expect(signerMayAnswerLater("nsec", timeout)).toBe(false);
    expect(signerMayAnswerLater("extension", new Error("invalid MAC"))).toBe(false);
    expect(signerMayAnswerLater("amber", new Error("The signer couldn't decrypt this message"))).toBe(false);
    const bunkerAnswer = Object.assign(new Error("failed to decrypt"), { name: "BunkerResponseError" });
    expect(signerMayAnswerLater("bunker", bunkerAnswer)).toBe(false);
    const bunkerNo = Object.assign(new Error("user rejected"), { name: "BunkerResponseError" });
    expect(signerMayAnswerLater("bunker", bunkerNo)).toBe(true);
  });
});
