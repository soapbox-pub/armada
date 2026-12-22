import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { describe, expect, it, vi } from "vitest";

import { MOCK_PAYMENT_HASH, MOCK_PREIMAGE, paymentHashOf } from "@/test/bolt11Mock";

import {
  bolt11AmountSats,
  bolt11Info,
  formatSats,
  receiptAmountSats,
  receiptZapRequest,
  onchainZapCandidates,
  receiptZapCandidates,
  tallyVerifiedZaps,
  verifyZapRumor,
  zapRumorTags,
} from "@/lib/zaps";

import type { NostrEvent } from "@nostrify/nostrify";
import type { ZapCandidate, ZapVerdict } from "@/lib/zaps";

vi.mock("light-bolt11-decoder", async (importOriginal) => {
  const { mockBolt11Decoder } = await import("@/test/bolt11Mock");
  return mockBolt11Decoder(await importOriginal<typeof import("light-bolt11-decoder")>());
});

// BOLT11 spec test vector: 2500u = 250000000 msats.
const REAL_INVOICE =
  "lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh";

// Receipts embed a SIGNED 9734 (tallyZaps verifies the signature).
const zapperSk = generateSecretKey();
const ZAPPER = getPublicKey(zapperSk);

let nextId = 0;
function receipt(opts: {
  id?: string;
  targetId?: string;
  sk?: Uint8Array;
  requestAmountMsats?: number;
  bolt11?: string;
  comment?: string;
  badDescription?: boolean;
  unsignedRequest?: boolean;
}): NostrEvent {
  const template = {
    kind: 9734,
    content: opts.comment ?? "",
    created_at: 0,
    tags: [
      ["e", opts.targetId ?? "target1"],
      ["p", "bb".repeat(32)],
      ...(opts.requestAmountMsats ? [["amount", String(opts.requestAmountMsats)]] : []),
    ],
  };
  const request = opts.unsignedRequest
    ? { ...template, pubkey: ZAPPER, id: "req", sig: "00".repeat(64) }
    : finalizeEvent(template, opts.sk ?? zapperSk);
  return {
    id: opts.id ?? `receipt${nextId++}`,
    kind: 9735,
    pubkey: "cc".repeat(32),
    content: "",
    created_at: 0,
    sig: "",
    tags: [
      ["e", opts.targetId ?? "target1"],
      ["p", "bb".repeat(32)],
      ...(opts.bolt11 ? [["bolt11", opts.bolt11]] : []),
      ["description", opts.badDescription ? "{not json" : JSON.stringify(request)],
    ],
  };
}

describe("formatSats", () => {
  it("formats plain, k, and m ranges", () => {
    expect(formatSats(950)).toBe("950");
    expect(formatSats(1000)).toBe("1k");
    expect(formatSats(1234)).toBe("1.2k");
    expect(formatSats(21000)).toBe("21k");
    expect(formatSats(1_500_000)).toBe("1.5m");
  });
});

describe("bolt11 decoding", () => {
  it("decodes amount and payment hash from a real invoice", () => {
    const info = bolt11Info(REAL_INVOICE);
    expect(info.amountMsats).toBe(250000000);
    expect(info.paymentHash).toBe(
      "0001020304050607080900010203040506070809000102030405060708090102",
    );
    expect(bolt11AmountSats(REAL_INVOICE)).toBe(250000);
  });

  it("returns nulls on garbage without throwing", () => {
    expect(bolt11Info("not an invoice")).toEqual({ amountMsats: null, paymentHash: null });
  });
});

describe("receipt parsing", () => {
  it("extracts the embedded zap request when its signature verifies", () => {
    expect(receiptZapRequest(receipt({}))?.pubkey).toBe(ZAPPER);
  });

  it("rejects malformed descriptions and unsigned/forged requests", () => {
    expect(receiptZapRequest(receipt({ badDescription: true }))).toBeNull();
    expect(receiptZapRequest(receipt({ unsignedRequest: true }))).toBeNull();
  });

  it("takes the amount from the bolt11 invoice, not from tags", () => {
    const r = receipt({ bolt11: "lnmock21000" });
    expect(receiptAmountSats(r, receiptZapRequest(r)!)).toBe(21);
  });

  it("returns 0 when there is no invoice or the request disagrees with it", () => {
    const bare = receipt({ requestAmountMsats: 5000 });
    expect(receiptAmountSats(bare, receiptZapRequest(bare)!)).toBe(0);
    const inflated = receipt({ requestAmountMsats: 500_000_000, bolt11: "lnmock21000" });
    expect(receiptAmountSats(inflated, receiptZapRequest(inflated)!)).toBe(0);
  });
});

const VERIFIED: ZapVerdict = { verdict: "verified" };
/** Tally one target's candidates as if every check passed (on-chain: paying `paid`). */
function tallyAll(candidates: ZapCandidate[], user?: string, paid?: (c: ZapCandidate) => number) {
  const tallies = tallyVerifiedZaps(
    candidates,
    (c) => (c.proof.type === "onchain" ? { verdict: "verified", sats: paid?.(c) ?? c.proof.claimedSats } : VERIFIED),
    user,
  );
  return tallies.get("target1") ?? { count: 0, totalSats: 0, mine: false, zaps: [], unverified: [] };
}

describe("receiptZapCandidates", () => {
  it("sums, sorts desc, dedupes by id, and detects mine", () => {
    const dupe = receipt({ id: "r1", bolt11: "lnmock21000" });
    const tally = tallyAll(
      receiptZapCandidates(
        [
          dupe,
          dupe, // dupe id
          receipt({ id: "r2", bolt11: "lnmock100000:h" + paymentHashOf("22".repeat(32)), comment: "gm" }),
        ],
        "target1",
      ),
      ZAPPER,
    );
    expect(tally.count).toBe(2);
    expect(tally.totalSats).toBe(121);
    expect(tally.zaps[0].sats).toBe(100);
    expect(tally.zaps[0].comment).toBe("gm");
    expect(tally.mine).toBe(true);
  });

  it("counts one payment once: same invoice under a fresh receipt id is dropped", () => {
    const tally = tallyAll(receiptZapCandidates([receipt({ bolt11: "lnmock21000" }), receipt({ bolt11: "lnmock21000" })], "target1"));
    expect(tally.count).toBe(1);
    expect(tally.totalSats).toBe(21);
  });

  it("drops receipts whose embedded request names a different target", () => {
    const spoofed = receipt({ bolt11: "lnmock21000", targetId: "other" });
    expect(receiptZapCandidates([spoofed], "target1")).toEqual([]);
  });

  it("drops receipts with no invoice to carry the amount", () => {
    expect(receiptZapCandidates([receipt({ requestAmountMsats: 21000 })], "target1")).toEqual([]);
  });

  it("drops a receipt whose recipient isn't the request's", () => {
    const r = receipt({ bolt11: "lnmock21000" });
    r.tags = r.tags.map((t) => (t[0] === "p" ? ["p", "ee".repeat(32)] : t));
    expect(receiptZapCandidates([r], "target1")).toEqual([]);
  });

  it("asks for the receipt's signer to be checked against the recipient's wallet", () => {
    const [c] = receiptZapCandidates([receipt({ bolt11: "lnmock21000" })], "target1");
    expect(c.recipient).toBe("bb".repeat(32));
    expect(c.proof).toEqual({ type: "receipt", signer: "cc".repeat(32) });
  });
});

describe("tallyVerifiedZaps", () => {
  const candidates = receiptZapCandidates(
    [receipt({ id: "ok", bolt11: "lnmock21000" }), receipt({ id: "bad", bolt11: "lnmock5000:h" + paymentHashOf("33".repeat(32)) }), receipt({ id: "unk", bolt11: "lnmock7000:h" + paymentHashOf("44".repeat(32)) })],
    "target1",
  );
  const verdicts: Record<string, ZapVerdict | undefined> = {
    ok: { verdict: "verified" },
    bad: { verdict: "forged" },
    unk: { verdict: "unverified" },
  };

  it("counts only the verified, lists the unverified apart and drops the forged", () => {
    const tally = tallyVerifiedZaps(candidates, (c) => verdicts[c.entry.id])!.get("target1")!;
    expect(tally.zaps.map((z) => z.id)).toEqual(["ok"]);
    expect(tally.totalSats).toBe(21);
    expect(tally.unverified?.map((z) => [z.id, z.sats, z.unverified])).toEqual([["unk", 0, true]]);
  });

  it("leaves out a zap still being checked", () => {
    expect(tallyVerifiedZaps(candidates, () => undefined).size).toBe(0);
  });

  it("drops a zap paying someone other than the message's author", () => {
    const tallies = tallyVerifiedZaps(candidates, () => VERIFIED, undefined, () => "ff".repeat(32));
    expect(tallies.size).toBe(0);
  });
});

// ── On-chain zap events (kind 8333) — NIP-29 public attribution ────────────

let onchainId = 0;
function onchainEvent(opts: {
  id?: string;
  targetId?: string;
  txid?: string;
  amountSats?: number;
  comment?: string;
  pubkey?: string;
}): NostrEvent {
  const txid = opts.txid ?? "ab".repeat(32);
  return {
    id: opts.id ?? `onchain${onchainId++}`,
    kind: 8333,
    pubkey: opts.pubkey ?? "dd".repeat(32),
    content: opts.comment ?? "",
    created_at: 0,
    sig: "",
    tags: [
      ["i", `bitcoin:tx:${txid}`],
      ["p", "bb".repeat(32)],
      ["e", opts.targetId ?? "target1"],
      ["amount", String(opts.amountSats ?? 1000)],
    ],
  };
}

describe("onchainZapCandidates", () => {
  it("never takes the amount tag: sats come from the verified transaction", () => {
    const [c] = onchainZapCandidates([onchainEvent({ amountSats: 100_000_000 })], "target1");
    expect(c.entry.sats).toBe(0);
    expect(c.proof).toMatchObject({ type: "onchain", claimedSats: 100_000_000 });
    const tally = tallyVerifiedZaps([c], () => ({ verdict: "verified", sats: 1000 })).get("target1")!;
    expect(tally.totalSats).toBe(1000);
  });

  it("drops a zap whose transaction doesn't verify", () => {
    const candidates = onchainZapCandidates([onchainEvent({})], "target1");
    expect(tallyVerifiedZaps(candidates, () => ({ verdict: "forged" })).size).toBe(0);
  });

  it("counts each transaction once, for the earliest event that verifies", () => {
    const thief = { ...onchainEvent({ id: "thief", txid: "11".repeat(32), pubkey: "ee".repeat(32) }), created_at: 1 };
    const real = { ...onchainEvent({ id: "real", txid: "11".repeat(32), pubkey: "ff".repeat(32) }), created_at: 2 };
    const copy = { ...onchainEvent({ id: "copy", txid: "11".repeat(32), pubkey: "ff".repeat(32) }), created_at: 3 };
    const candidates = onchainZapCandidates([thief, real, copy], "target1");
    // The thief's event names a transaction they didn't fund, so it fails and can't displace the real one.
    const tally = tallyVerifiedZaps(candidates, (c) => (c.entry.id === "thief" ? { verdict: "forged" } : { verdict: "verified", sats: 500 }), "ff".repeat(32)).get("target1")!;
    expect(tally.zaps.map((z) => z.id)).toEqual(["real"]);
    expect(tally.mine).toBe(true);
  });

  it("sums, sorts desc, and detects mine", () => {
    const tally = tallyAll(
      onchainZapCandidates(
        [
          onchainEvent({ id: "e1", txid: "11".repeat(32), amountSats: 500, pubkey: "ee".repeat(32) }),
          onchainEvent({ id: "e3", txid: "22".repeat(32), amountSats: 2000, comment: "nice", pubkey: "ff".repeat(32) }),
        ],
        "target1",
      ),
      "ff".repeat(32),
    );
    expect(tally.count).toBe(2);
    expect(tally.totalSats).toBe(2500);
    expect(tally.zaps[0].sats).toBe(2000);
    expect(tally.zaps[0].comment).toBe("nice");
    expect(tally.mine).toBe(true);
  });

  it("drops events whose e tag names a different target, and self-zaps", () => {
    expect(onchainZapCandidates([onchainEvent({ targetId: "other", txid: "33".repeat(32) })], "target1")).toEqual([]);
    expect(onchainZapCandidates([onchainEvent({ pubkey: "bb".repeat(32) })], "target1")).toEqual([]);
  });

  it("drops malformed events (bad kind, missing i tag, bad amount)", () => {
    const good = onchainEvent({ txid: "44".repeat(32) });
    const badKind = { ...onchainEvent({ txid: "55".repeat(32) }), kind: 9 };
    const noI = onchainEvent({ txid: "66".repeat(32) });
    noI.tags = noI.tags.filter((t) => t[0] !== "i");
    const noAmount = onchainEvent({ txid: "77".repeat(32) });
    noAmount.tags = noAmount.tags.filter((t) => t[0] !== "amount");
    const candidates = onchainZapCandidates([good, badKind, noI, noAmount], "target1");
    expect(candidates.length).toBe(1);
    expect(candidates[0].entry.rail).toBe("onchain");
  });
});

describe("verifyZapRumor (CORD.md)", () => {
  const rumor = (over: Partial<{ kind: number; tags: string[][] }> = {}) => ({
    kind: 9735,
    tags: zapRumorTags({
      targetId: "t1",
      targetKind: 9,
      recipient: "bb".repeat(32),
      amountMsats: 21000,
      bolt11: "lnmock21000",
      preimage: MOCK_PREIMAGE,
    }),
    ...over,
  });

  it("accepts a valid preimage + matching amount and returns the payment hash", () => {
    expect(verifyZapRumor(rumor())).toBe(MOCK_PAYMENT_HASH);
  });

  it("rejects a wrong preimage", () => {
    const bad = rumor();
    bad.tags = bad.tags.map((t) => (t[0] === "preimage" ? ["preimage", "22".repeat(32)] : t));
    expect(verifyZapRumor(bad)).toBeNull();
  });

  it("rejects an amount tag that disagrees with the invoice", () => {
    const bad = rumor();
    bad.tags = bad.tags.map((t) => (t[0] === "amount" ? ["amount", "999000"] : t));
    expect(verifyZapRumor(bad)).toBeNull();
  });

  it("rejects amountless invoices", () => {
    const bad = rumor();
    bad.tags = bad.tags.map((t) => (t[0] === "bolt11" ? ["bolt11", "lnmock21000:x"] : t));
    expect(verifyZapRumor(bad)).toBeNull();
  });

  it("rejects missing proof tags and wrong kinds", () => {
    expect(verifyZapRumor({ kind: 9735, tags: [["bolt11", "lnmock21000"]] })).toBeNull();
    expect(verifyZapRumor({ kind: 9, tags: rumor().tags })).toBeNull();
  });

  it("omits the e tag when the send path adds the target itself", () => {
    const tags = zapRumorTags({
      targetId: "t1",
      targetKind: 9,
      recipient: "bb".repeat(32),
      amountMsats: 21000,
      bolt11: "lnmock21000",
      preimage: MOCK_PREIMAGE,
      omitTarget: true,
    });
    expect(tags.some((t) => t[0] === "e")).toBe(false);
  });
});
