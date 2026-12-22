import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { bech32 } from "@scure/base";
import { describe, expect, it } from "vitest";

import type { TxDetail } from "@/lib/esploraApi";
import { nostrPubkeyToBitcoinAddress } from "@/lib/bitcoin";
import { bolt11DescriptionHash, bolt11Payee, checkInvoicePayee, checkReceiptSigner, onchainZapPaid } from "@/lib/zapVerify";

// BOLT11 spec vectors, signed by this node.
const SPEC_NODE = "03e7156ae33b0a208d0744199163177e909e80176e55d97a2f221ede0f934dd9ad";
const SPEC_HASHED =
  "lnbc20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqhp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqs9qrsgq7ea976txfraylvgzuxs8kgcw23ezlrszfnh8r6qtfpr6cxga50aj6txm9rxrydzd06dfeawfk6swupvz4erwnyutnjq7x39ymw6j38gp7ynn44";
const SPEC_PLAIN =
  "lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq9qrsgq357wnc5r2ueh7ck6q93dj32dlqnls087fxdwk8qakdyafkq3yap9us6v52vjjsrvywa6rt52cm9r9zqt8r2t7mlcwspyetp5h2tztugp9lfyql";
// The string SPEC_HASHED's description hash commits to.
const SPEC_METADATA =
  "One piece of chocolate cake, one icecream cone, one pickle, one slice of swiss cheese, one slice of salami, one lollypop, one piece of cherry pie, one sausage, one cupcake, and one slice of watermelon";

function toWords(n: number, count: number): number[] {
  const out: number[] = [];
  for (let i = count - 1; i >= 0; i--) out.push(Math.floor(n / 32 ** i) % 32);
  return out;
}

/** A minimal BOLT11 invoice (payment hash + description hash) signed by `sk`. */
function invoice(sk: Uint8Array, metadata: string): string {
  const tag = (code: number, bytes: Uint8Array) => {
    const words = bech32.toWords(bytes);
    return [code, ...toWords(words.length, 2), ...words];
  };
  const data = [
    ...toWords(1_700_000_000, 7),
    ...tag(1, new Uint8Array(32).fill(7)),
    ...tag(23, sha256(new TextEncoder().encode(metadata))),
  ];
  const bits = data.length * 5;
  const bytes = new Uint8Array(Math.ceil(bits / 8));
  data.forEach((w, i) => {
    for (let b = 0; b < 5; b++) if ((w >> (4 - b)) & 1) bytes[(i * 5 + b) >> 3] |= 0x80 >> ((i * 5 + b) & 7);
  });
  const hash = sha256(new Uint8Array([...new TextEncoder().encode("lnbc"), ...bytes]));
  const sig = secp256k1.sign(hash, sk, { prehash: false, format: "recovered" });
  // noble puts the recovery byte first; BOLT11 last.
  const bolt = new Uint8Array([...sig.slice(1), sig[0]]);
  return bech32.encode("lnbc", [...data, ...bech32.toWords(bolt)], false);
}

describe("bolt11Payee", () => {
  it("recovers the signing node from the spec vectors", () => {
    expect(bolt11Payee(SPEC_HASHED)).toBe(SPEC_NODE);
    expect(bolt11Payee(SPEC_PLAIN)).toBe(SPEC_NODE);
    expect(bolt11DescriptionHash(SPEC_HASHED)).toBe(bytesToHex(sha256(new TextEncoder().encode(SPEC_METADATA))));
  });

  it("recovers the node of an invoice it signed", () => {
    const sk = secp256k1.utils.randomSecretKey();
    expect(bolt11Payee(invoice(sk, "m"))).toBe(bytesToHex(secp256k1.getPublicKey(sk, true)));
  });

  it("returns null on garbage", () => {
    expect(bolt11Payee("lnbc1garbage")).toBeNull();
    expect(bolt11Payee("")).toBeNull();
  });
});

/** An LNURL service answering for `name@<host>` with `metadata`, its invoices `pr`. */
function lnurlService(host: string, opts: { metadata: string; pr: string; nostrPubkey?: string }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.host !== host) throw new Error("unreachable");
    const body = url.pathname.startsWith("/.well-known/lnurlp/")
      ? {
          tag: "payRequest",
          callback: "https://" + host + "/cb",
          minSendable: 1000,
          maxSendable: 1e9,
          metadata: opts.metadata,
          ...(opts.nostrPubkey ? { allowsNostr: true, nostrPubkey: opts.nostrPubkey } : {}),
        }
      : { pr: opts.pr };
    return new Response(JSON.stringify(body));
  }) as typeof fetch;
}

describe("checkInvoicePayee", () => {
  it("verifies an invoice from the recipient's wallet node, for its metadata", async () => {
    const wallet = lnurlService("a.test", { metadata: SPEC_METADATA, pr: SPEC_HASHED });
    expect(await checkInvoicePayee(SPEC_HASHED, { lightning: [{ lud16: "alice@a.test" }], bitcoin: [] }, wallet)).toBe("verified");
  });

  it("doesn't verify an invoice the sender's own node issued with the wallet's metadata hash", async () => {
    const wallet = lnurlService("b.test", { metadata: SPEC_METADATA, pr: SPEC_HASHED });
    const forged = invoice(secp256k1.utils.randomSecretKey(), SPEC_METADATA);
    expect(await checkInvoicePayee(forged, { lightning: [{ lud16: "bob@b.test" }], bitcoin: [] }, wallet)).toBe("unverified");
  });

  it("doesn't verify an invoice for another account's metadata on the same node", async () => {
    const wallet = lnurlService("c.test", { metadata: "carol's", pr: SPEC_HASHED });
    expect(await checkInvoicePayee(SPEC_HASHED, { lightning: [{ lud16: "carol@c.test" }], bitcoin: [] }, wallet)).toBe("unverified");
  });

  it("leaves it unverified without a lightning address", async () => {
    expect(await checkInvoicePayee(SPEC_HASHED, { lightning: [], bitcoin: [] })).toBe("unverified");
  });
});

describe("checkReceiptSigner", () => {
  const PROVIDER = "aa".repeat(32);
  it("verifies a receipt signed by the recipient's provider and calls another signer forged", async () => {
    const wallet = lnurlService("d.test", { metadata: "m", pr: SPEC_HASHED, nostrPubkey: PROVIDER });
    const wallets = { lightning: [{ lud16: "dave@d.test" }], bitcoin: [] };
    expect(await checkReceiptSigner(PROVIDER, wallets, wallet)).toBe("verified");
    expect(await checkReceiptSigner("bb".repeat(32), wallets, wallet)).toBe("forged");
  });

  it("leaves it unverified when no provider can be asked", async () => {
    const offline = (async () => { throw new Error("offline"); }) as typeof fetch;
    expect(await checkReceiptSigner(PROVIDER, { lightning: [{ lud16: "erin@e.test" }], bitcoin: [] }, offline)).toBe("unverified");
    expect(await checkReceiptSigner(PROVIDER, { lightning: [], bitcoin: [] })).toBe("unverified");
  });
});

describe("onchainZapPaid", () => {
  const key = (n: number) => bytesToHex(secp256k1.getPublicKey(hexToBytes(n.toString(16).padStart(64, "0")), true).slice(1));
  const sender = nostrPubkeyToBitcoinAddress(key(1));
  const alice = nostrPubkeyToBitcoinAddress(key(2));
  const bob = nostrPubkeyToBitcoinAddress(key(3));
  const tx = (inputs: string[], outputs: Array<[string, number]>): TxDetail => ({
    txid: "ab".repeat(32), version: 2, locktime: 0, size: 0, weight: 0, fee: 0, confirmed: true,
    inputs: inputs.map((address) => ({ txid: "cd".repeat(32), vout: 0, address, value: 1_000_000, isCoinbase: false })),
    outputs: outputs.map(([address, value]) => ({ address, value, scriptpubkeyType: "v1_p2tr", spent: false })),
    totalInput: 0, totalOutput: 0,
  });

  it("takes the amount from the output paying the recipient, not counting change", () => {
    expect(onchainZapPaid(tx([sender], [[alice, 1500], [sender, 90_000]]), sender, new Set([alice]))).toBe(1500);
  });

  it("rejects a transaction the sender didn't fund", () => {
    expect(onchainZapPaid(tx([bob], [[alice, 1500]]), sender, new Set([alice]))).toBeNull();
  });

  it("rejects a transaction that doesn't pay the recipient", () => {
    expect(onchainZapPaid(tx([sender], [[bob, 1500]]), sender, new Set([alice]))).toBeNull();
  });
});
