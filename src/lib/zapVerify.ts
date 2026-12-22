/**
 * Checks a zap against what it claims to have paid, beyond what the event
 * itself can prove (see `@/lib/zaps` for the structural checks):
 *
 *  - a NIP-57 receipt (kind 9735) is signed by the recipient's LNURL wallet
 *    (its `nostrPubkey`), not just by anyone;
 *  - a CORD.md zap rumor's invoice was issued by the recipient's LNURL wallet:
 *    the preimage only proves the sender paid (or made) the invoice, so its
 *    payee node and description hash must be the wallet's;
 *  - an on-chain zap (kind 8333) names a transaction that spends from the
 *    sender's derived Taproot address and pays the recipient, and its amount
 *    is what that transaction paid, never the `amount` tag.
 *
 * Wallet facts (an LNURL address's `nostrPubkey`, metadata hash and payee
 * node) are public and cached per address.
 */

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { bech32 } from "@scure/base";
import { decode as decodeBolt11 } from "light-bolt11-decoder";

import { BoundedMap } from "@/lib/boundedMap";
import { fetchTxDetail, type TxDetail } from "@/lib/esploraApi";
import { fetchLnurlInvoice, resolveLnurlPay, type LnurlPayParams } from "@/lib/lnurl";

/** A lightning address as a profile or NIP-A3 target gives it. */
export interface LightningSource {
  lud16?: string;
  lud06?: string;
}

/** Where a recipient can be paid, from their kind 0 and NIP-A3 targets. */
export interface RecipientWallets {
  lightning: LightningSource[];
  /** Plain on-chain addresses besides the derived Taproot one. */
  bitcoin: string[];
}

/** What an LNURL-pay address says about its wallet. */
interface LnurlWalletInfo {
  params: LnurlPayParams;
  /** Lowercase hex sha256 of the LUD-06 `metadata` string, the invoices' description hash. */
  metadataHash: string | null;
}

/** Convert 5-bit words to bytes, zero-padding the last byte (BOLT11's signed data). */
function wordsToBytesPadded(words: number[]): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const w of words) {
    acc = (acc << 5) | w;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out.push((acc << (8 - bits)) & 0xff);
  return new Uint8Array(out);
}

/**
 * The node that signed a BOLT11 invoice (compressed pubkey hex), recovered
 * from its signature, or the `n` field when it names the same key. Null if
 * undecodable or the `n` field names another key. Never throws.
 */
export function bolt11Payee(invoice: string): string | null {
  try {
    const lower = invoice.trim().toLowerCase();
    const { prefix, words } = bech32.decode(lower as `${string}1${string}`, false);
    if (words.length <= 104 + 7) return null;
    const data = words.slice(0, -104);
    const sig = bech32.fromWords(words.slice(-104));
    const message = new Uint8Array([...new TextEncoder().encode(prefix), ...wordsToBytesPadded(data)]);
    const recovered = secp256k1.Signature.fromBytes(sig.slice(0, 64), "compact")
      .addRecoveryBit(sig[64])
      .recoverPublicKey(sha256(message))
      .toHex(true);
    const named = (decodeBolt11(lower).sections as Array<{ name: string; value?: unknown }>)
      .find((s) => s.name === "payee")?.value;
    if (typeof named === "string" && named.toLowerCase() !== recovered) return null;
    return recovered;
  } catch {
    return null;
  }
}

/** An invoice's description hash (lowercase hex), or null. Never throws. */
export function bolt11DescriptionHash(invoice: string): string | null {
  try {
    const value = (decodeBolt11(invoice.trim()).sections as Array<{ name: string; value?: unknown }>)
      .find((s) => s.name === "description_hash")?.value;
    return typeof value === "string" ? value.toLowerCase() : null;
  } catch {
    return null;
  }
}

function sourceKey(source: LightningSource): string | null {
  const key = source.lud16?.trim().toLowerCase() || source.lud06?.trim().toLowerCase();
  return key || null;
}

const walletInfo = new BoundedMap<string, Promise<LnurlWalletInfo | null>>({
  name: "zap-lnurl-wallets",
  max: 512,
  keepOnLogout: true,
  maxAgeMs: 30 * 60_000,
});

const walletPayee = new BoundedMap<string, Promise<string | null>>({
  name: "zap-lnurl-payees",
  max: 512,
  keepOnLogout: true,
  maxAgeMs: 6 * 60 * 60_000,
});

/** An LNURL address's pay params, cached per address. Null if unreachable or not payable. */
function lnurlWallet(source: LightningSource, fetchFn: typeof fetch): Promise<LnurlWalletInfo | null> {
  const key = sourceKey(source);
  if (!key) return Promise.resolve(null);
  const hit = walletInfo.get(key);
  if (hit) return hit;
  const pending = resolveLnurlPay(source, fetchFn).then(
    (params) => ({
      params,
      metadataHash: params.metadata ? bytesToHex(sha256(new TextEncoder().encode(params.metadata))) : null,
    }),
    () => {
      // Unreachable now isn't unreachable for the session.
      walletInfo.delete(key);
      return null;
    },
  );
  walletInfo.set(key, pending);
  return pending;
}

/**
 * The node an LNURL address's invoices are paid to: one minimum-amount
 * invoice, never paid, fetched once per address and cached.
 */
function lnurlPayee(source: LightningSource, info: LnurlWalletInfo, fetchFn: typeof fetch): Promise<string | null> {
  const key = sourceKey(source)!;
  const hit = walletPayee.get(key);
  if (hit) return hit;
  const pending = fetchLnurlInvoice(info.params, { amountMsats: Math.max(info.params.minSendable, 1000) }, fetchFn).then(
    (invoice) => bolt11Payee(invoice),
    () => {
      walletPayee.delete(key);
      return null;
    },
  );
  walletPayee.set(key, pending);
  return pending;
}

/**
 * "verified": the check passed. "forged": every wallet the recipient names
 * was asked and none stands behind it. "unverified": it couldn't be checked
 * (no lightning address, or none reachable).
 */
export type ZapCheckVerdict = "verified" | "forged" | "unverified";

/** Whether a NIP-57 receipt's signer is the recipient's LNURL wallet (its `nostrPubkey`). */
export async function checkReceiptSigner(
  signer: string,
  wallets: RecipientWallets,
  fetchFn: typeof fetch = fetch,
): Promise<ZapCheckVerdict> {
  const infos = await Promise.all(wallets.lightning.map((s) => lnurlWallet(s, fetchFn)));
  const known = infos.filter((i): i is LnurlWalletInfo => !!i?.params.nostrPubkey);
  if (known.some((i) => i.params.nostrPubkey === signer)) return "verified";
  return known.length > 0 ? "forged" : "unverified";
}

/**
 * Whether a CORD.md zap's invoice was issued by the recipient's LNURL wallet:
 * its payee is the node that wallet's invoices are paid to, and its
 * description hash is the wallet's metadata hash (LUD-06). A wallet whose
 * node can't be learned, or that answers otherwise, leaves it unverified.
 */
export async function checkInvoicePayee(
  invoice: string,
  wallets: RecipientWallets,
  fetchFn: typeof fetch = fetch,
): Promise<ZapCheckVerdict> {
  const payee = bolt11Payee(invoice);
  const hash = bolt11DescriptionHash(invoice);
  if (!payee || !hash) return "unverified";
  for (const source of wallets.lightning) {
    const info = await lnurlWallet(source, fetchFn);
    if (!info || info.metadataHash !== hash) continue;
    if ((await lnurlPayee(source, info, fetchFn)) === payee) return "verified";
  }
  return "unverified";
}

/**
 * Sats a transaction paid a zap's recipient, or null if it doesn't stand
 * behind the zap: no input spends from the sender's address, or no output
 * (other than change back to the sender) pays one of the recipient's.
 */
export function onchainZapPaid(
  tx: TxDetail,
  senderAddress: string,
  recipientAddresses: ReadonlySet<string>,
): number | null {
  if (!senderAddress) return null;
  if (!tx.inputs.some((i) => i.address === senderAddress)) return null;
  let paid = 0;
  for (const o of tx.outputs) {
    if (!o.address || o.address === senderAddress || !recipientAddresses.has(o.address)) continue;
    paid += o.value;
  }
  return paid > 0 ? paid : null;
}

/**
 * Verify a kind 8333 on-chain zap: fetch its transaction and return the sats
 * it paid the recipient (capped at the claim, when one is made), or null.
 */
export async function verifyOnchainZapTx(opts: {
  txid: string;
  sender: string;
  recipient: string;
  /** The `amount` tag; never shown, only an upper bound. */
  claimedSats: number;
  wallets: RecipientWallets;
  esploraApis: string[];
  signal?: AbortSignal;
}): Promise<number | null> {
  if (opts.sender === opts.recipient) return null;
  // Address derivation pulls @scure/btc-signer; keep it out of the entry bundle.
  const { nostrPubkeyToBitcoinAddress } = await import("@/lib/bitcoin");
  const senderAddress = nostrPubkeyToBitcoinAddress(opts.sender);
  const recipientAddresses = new Set([nostrPubkeyToBitcoinAddress(opts.recipient), ...opts.wallets.bitcoin].filter(Boolean));
  if (!senderAddress || recipientAddresses.size === 0) return null;
  let tx: TxDetail;
  try {
    tx = await fetchTxDetail(opts.txid, opts.esploraApis, opts.signal);
  } catch {
    return null;
  }
  if (tx.txid && tx.txid.toLowerCase() !== opts.txid) return null;
  const paid = onchainZapPaid(tx, senderAddress, recipientAddresses);
  if (paid === null) return null;
  return opts.claimedSats > 0 ? Math.min(paid, opts.claimedSats) : paid;
}
