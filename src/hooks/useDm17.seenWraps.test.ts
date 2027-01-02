import { NSecSigner } from "@nostrify/nostrify";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/nativeNotifications", () => ({ nativeDmCoverage: async () => new Map() }));

import { clearDm17SessionState, openLiveDm17Wraps } from "@/hooks/useDm17";
import { getArmadaDB } from "@/lib/db/armadaDB";
import { SCHEMA_MIGRATIONS } from "@/lib/db/schema";
import { writeFolded } from "@/lib/foldedCache";
import { bufferLiveDmWraps, DM17_SEEN_CHUNK_IDS, dm17SeenWrapsPrefix, readDm17SeenWrapIds } from "@/lib/nip17/dm17Store";
import { buildDmRumor, dmChatTags, KIND_DM_CHAT, sealDmRumor, wrapDmSeal } from "@/lib/nip17/protocol";

/**
 * Each live NIP-17 DM appends its wrap id to the account's opened-wrap log, rather
 * than rewriting the whole set (up to 4096 ids, ~270 KB, across the Android bridge
 * per DM). What it must not break: a later launch still knows every id, including
 * the ones an older build stored as one value (migrated by schema v9).
 */

const hexId = (i: number) => i.toString(16).padStart(64, "0");

describe("NIP-17 opened-wrap persistence", () => {
  it("writes about one id per live DM, and a later launch reads back old and new ids", async () => {
    const sk = generateSecretKey();
    const self = getPublicKey(sk);
    const sender = new NSecSigner(generateSecretKey());
    const senderPk = await sender.getPublicKey();
    const ctx = { nostr: {} as never, signer: new NSecSigner(sk) as never, self, method: "nsec", relays: [] };

    // What an older build left: one value holding every id.
    const PRIOR = 3000;
    await writeFolded(`dm17-seen:${self}`, Array.from({ length: PRIOR }, (_, i) => hexId(i)));
    await SCHEMA_MIGRATIONS.find((m) => m.to === 9)!.run(undefined);
    expect(await getArmadaDB().kv.get(`folded:dm17-seen:${self}`)).toBeUndefined();

    const kv = getArmadaDB().kv;
    const written: number[] = [];
    const real = kv.set.bind(kv);
    const spy = vi.spyOn(kv, "set").mockImplementation((key: string, value: unknown) => {
      if (key.includes("dm17-seen")) written.push(typeof value === "string" ? value.length : JSON.stringify(value).length);
      return real(key, value as never);
    });

    const LIVE = 20;
    const live: string[] = [];
    for (let i = 0; i < LIVE; i++) {
      const rumor = buildDmRumor({ kind: KIND_DM_CHAT, content: `live message ${i}`, tags: dmChatTags([self]), pubkey: senderPk, createdAt: Math.floor(Date.now() / 1000) });
      const wrap = await wrapDmSeal(await sealDmRumor(rumor, self, sender), self);
      live.push(wrap.id);
      bufferLiveDmWraps([wrap], { live: true });
      await expect(openLiveDm17Wraps(ctx)).resolves.toBe("consumed");
    }
    // The log is written on a debounce: under load the first write can precede the last ids.
    await vi.waitFor(async () => {
      const stored = (await kv.list<string>({ prefix: dm17SeenWrapsPrefix(self) })).map((c) => c.value).join("");
      expect(live.filter((id) => !stored.includes(id))).toEqual([]);
    }, { timeout: 15_000, interval: 100 });
    spy.mockRestore();

    // Only the open chunk is rewritten, never the whole set.
    expect(Math.max(...written)).toBeLessThanOrEqual(DM17_SEEN_CHUNK_IDS * 64);
    expect(written.reduce((a, b) => a + b, 0)).toBeLessThan(PRIOR * 64);

    clearDm17SessionState();
    const reloaded = new Set(await readDm17SeenWrapIds(self));
    expect(reloaded.size).toBe(PRIOR + LIVE);
    for (const id of live) expect(reloaded.has(id)).toBe(true);
    expect(reloaded.has(hexId(0))).toBe(true);
  }, 60_000);
});
