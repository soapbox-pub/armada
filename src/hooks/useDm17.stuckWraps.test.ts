import { NSecSigner } from "@nostrify/nostrify";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/nativeNotifications", () => ({ nativeDmCoverage: async () => new Map() }));

import { clearDm17SessionState, openLiveDm17Wraps, rescanDm17Messages, retryStuckDm17Wraps, syncDm17Inbox } from "@/hooks/useDm17";
import { getArmadaDB } from "@/lib/db/armadaDB";
import { idLogChunkKey } from "@/lib/db/idLog";
import { __resetDecryptConsentForTests, setDecryptConsent } from "@/lib/decryptConsent";
import { bufferLiveDmWraps, dm17SeenWrapsPrefix, queryDm17Thread, readDm17SeenWrapIds } from "@/lib/nip17/dm17Store";
import { buildDmRumor, dmChatTags, KIND_DM_CHAT, sealDmRumor, wrapDmSeal } from "@/lib/nip17/protocol";
import { noteSignerAnswered } from "@/lib/signerAnswers";
import { noteStuckWrap, resetStuckWraps, signerMayAnswerLater, stuckWrapsFor, waitsOnSigner } from "@/lib/nip17/stuckWraps";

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

  it("are asked for by themselves a few times at most, and never after a no", () => {
    const wrap = (id: string) => ({ id, content: "" }) as never;
    const base = Date.now() + 10_000;
    // Away: failing again with nothing answered between says nothing about the wrap.
    for (let i = 0; i < 5; i++) noteStuckWrap("me", wrap("away"), false, base + i);
    noteSignerAnswered(base + 10);
    expect(waitsOnSigner("me", "away")).toBe(false);
    // Junk: the signer opens others, never this one.
    for (let i = 1; i <= 3; i++) {
      noteStuckWrap("me", wrap("junk"), false, base + i * 100);
      noteSignerAnswered(base + i * 100 + 1);
      expect(waitsOnSigner("me", "junk")).toBe(i === 3);
    }
    noteStuckWrap("me", wrap("declined"), true, base + 1_000);
    noteSignerAnswered(base + 2_000);
    expect(waitsOnSigner("me", "declined")).toBe(true);
    expect(stuckWrapsFor("me")).toHaveLength(3);
    noteSignerAnswered(0);
  });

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

  it("are all opened by a rescan asked for by hand, which the automatic scan leaves alone", async () => {
    setDecryptConsent("allowed");
    const sk = generateSecretKey();
    const self = getPublicKey(sk);
    const sender = new NSecSigner(generateSecretKey());
    const senderPk = await sender.getPublicKey();
    const { signer, state } = flakySigner(sk);
    const wrapOf = async (content: string) => wrapDmSeal(await sealDmRumor(
      buildDmRumor({ kind: KIND_DM_CHAT, content, tags: dmChatTags([self]), pubkey: senderPk, createdAt: Math.floor(Date.now() / 1000) }),
      self, sender,
    ), self);
    const stuck = await wrapOf("stuck on the signer");
    // What an older build left: a wrap the signer never answered, logged as seen.
    const markedSeen = await wrapOf("marked seen while the signer was away");
    await getArmadaDB().kv.set(idLogChunkKey(dm17SeenWrapsPrefix(self), 0), markedSeen.id);

    const reads: string[] = [];
    const answer = async () => [stuck, markedSeen];
    const nostr = { relay: (url: string) => ({ query: answer, queryStrict: () => (reads.push(url), answer()) }) };
    const ctx = { nostr: nostr as never, signer: signer as never, self, method: "bunker", relays: ["wss://inbox.example"] };

    bufferLiveDmWraps([stuck], { live: true });
    await openLiveDm17Wraps(ctx, { interactive: true });
    expect(stuckWrapsFor(self).map((w) => w.id)).toEqual([stuck.id]);

    // The signer is back, but has answered nothing yet: the automatic scan asks it nothing.
    state.down = false;
    const asked = state.asked;
    await syncDm17Inbox(ctx, { force: true, full: true });
    expect(state.asked).toBe(asked);

    await expect(rescanDm17Messages(ctx)).resolves.toEqual({ reached: true, stuck: 0 });
    expect(reads.length).toBeGreaterThanOrEqual(2);
    const thread = await queryDm17Thread(self, [senderPk], { limit: 10 });
    expect(thread.map((m) => m.content).sort()).toEqual(["marked seen while the signer was away", "stuck on the signer"]);
  }, 30_000);
});
