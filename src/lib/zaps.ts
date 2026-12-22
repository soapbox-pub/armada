/**
 * Pure zap helpers. NIP-29: public NIP-57 kind-9735 receipts, as candidates
 * from {@link receiptZapCandidates} (bolt11 is the amount's source of truth).
 * Concord: CORD.md private zaps — a sealed 9735-shaped rumor with a `preimage`
 * tag, checked locally by {@link verifyZapRumor}. Either way, and for kind 8333,
 * what the event can't prove is checked by `@/lib/zapVerify` before
 * {@link tallyVerifiedZaps} counts it.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { decode as decodeBolt11 } from "light-bolt11-decoder";
import { verifyEvent } from "nostr-tools/pure";

import type { NostrEvent } from "@nostrify/nostrify";
import type { Event as NostrToolsEvent } from "nostr-tools/pure";
import { getLocale, t } from "@/i18n";
import type { NostrRumor } from "@/lib/nostrRumor";

/** Bounded insertion-order cache (entries are immutable; the cap only bounds memory). */
function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, cap = 4096): V {
  if (map.size >= cap) map.delete(map.keys().next().value as K);
  map.set(key, value);
  return value;
}

export const KIND_ZAP_RECEIPT = 9735;
/** On-chain Bitcoin zap attribution (kind 8333). */
export const KIND_ONCHAIN_ZAP = 8333;
/** How the sats were sent. */
export type ZapRail = "lightning" | "onchain";

/** One zap on a message. */
export interface ZapEntry {
  /** Receipt event id (NIP-29) or rumor id (Concord). */
  id: string;
  /** The zapper's pubkey (embedded 9734 author for NIP-29; seal author for Concord). */
  pubkey: string;
  /** Verified sats; 0 for an unverified entry. */
  sats: number;
  comment: string;
  /** The payment rail: Lightning (NIP-57) or on-chain Bitcoin (kind 8333). */
  rail: ZapRail;
  /** Couldn't be checked against the recipient's wallet: shown as such, never counted. */
  unverified?: boolean;
}

/** Aggregated zaps for one message. */
export interface ZapTally {
  /** Verified zaps only. */
  totalSats: number;
  count: number;
  /** Whether the current user is among the (verified) zappers. */
  mine: boolean;
  /** Verified zaps, largest first. */
  zaps: ZapEntry[];
  /** Zaps that couldn't be checked, shown apart and left out of the total. */
  unverified?: ZapEntry[];
}

/**
 * What a zap must be checked against before it counts (see `@/lib/zapVerify`):
 *
 * - `receipt`: a NIP-57 receipt, whose signer must be the recipient's LNURL
 *   wallet (`nostrPubkey`).
 * - `invoice`: a CORD.md zap rumor, whose invoice must have been issued by the
 *   recipient's LNURL wallet (the preimage only proves the sender paid it).
 * - `onchain`: a kind 8333, whose transaction must spend from the sender's
 *   derived address and pay the recipient; its sats are what it paid.
 */
export type ZapProof =
  | { type: "receipt"; signer: string }
  | { type: "invoice"; bolt11: string }
  | { type: "onchain"; txid: string; claimedSats: number; at: number };

/** A zap the event structure stands behind, waiting on its {@link ZapProof}. */
export interface ZapCandidate {
  target: string;
  /** The `p` the zap pays. */
  recipient: string;
  /** Sats as claimed (on-chain: 0 until verified). */
  entry: ZapEntry;
  proof: ZapProof;
}

/**
 * The outcome of checking a candidate: "verified" (with the on-chain sats),
 * "forged" (the recipient's wallet doesn't stand behind it: dropped), or
 * "unverified" (couldn't be checked).
 */
export interface ZapVerdict {
  verdict: "verified" | "forged" | "unverified";
  sats?: number;
}

/** Whether a tally has anything to show: a counted zap, or one listed as unverified. */
export function hasZaps(tally: ZapTally): boolean {
  return tally.count > 0 || (tally.unverified?.length ?? 0) > 0;
}

/** "1234567" → "1.2m", "21000" → "21k", "950" → "950". */
export function formatSats(sats: number): string {
  if (sats >= 1_000_000) return t({ id: "zaps.millions", defaultMessage: "{value}m" }, { value: trimmed(sats / 1_000_000) });
  if (sats >= 1_000) return t({ id: "zaps.thousands", defaultMessage: "{value}k" }, { value: trimmed(sats / 1_000) });
  return String(sats);
}

// Every zap pill formats through this; building an Intl.NumberFormat per call is the cost.
let trimmedFormat: { locale: string; format: Intl.NumberFormat } | undefined;

function trimmed(n: number): string {
  const locale = getLocale();
  if (trimmedFormat?.locale !== locale) {
    trimmedFormat = { locale, format: new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }) };
  }
  return trimmedFormat.format.format(Math.round(n * 10) / 10);
}

interface Bolt11Info {
  /** Millisats, or null for an amountless invoice. */
  amountMsats: number | null;
  /** Lowercase hex payment hash, or null if absent/undecodable. */
  paymentHash: string | null;
}

/** Decode the two invoice fields zaps care about. Never throws. */
export function bolt11Info(invoice: string): Bolt11Info {
  try {
    const decoded = decodeBolt11(invoice.trim());
    let amountMsats: number | null = null;
    let paymentHash: string | null = null;
    for (const section of decoded.sections as Array<{ name: string; value?: unknown }>) {
      if (section.name === "amount") {
        const n = Number(section.value);
        if (Number.isFinite(n) && n > 0) amountMsats = n;
      } else if (section.name === "payment_hash" && typeof section.value === "string") {
        paymentHash = section.value.toLowerCase();
      }
    }
    return { amountMsats, paymentHash };
  } catch {
    return { amountMsats: null, paymentHash: null };
  }
}

/** Whole sats encoded in an invoice, or null (amountless/undecodable). */
export function bolt11AmountSats(invoice: string): number | null {
  const { amountMsats } = bolt11Info(invoice);
  return amountMsats === null ? null : Math.floor(amountMsats / 1000);
}

function tagValue(ev: NostrRumor, name: string): string | undefined {
  return ev.tags.find((t) => t[0] === name)?.[1];
}

/**
 * The embedded kind-9734 request, signature-verified (the only
 * self-authenticating part; prevents spoofed zappers). Cached per receipt id.
 */
const requestCache = new Map<string, NostrEvent | null>();
export function receiptZapRequest(receipt: NostrRumor): NostrEvent | null {
  const hit = requestCache.get(receipt.id);
  if (hit !== undefined) return hit;

  const description = tagValue(receipt, "description");
  if (!description) return boundedSet(requestCache, receipt.id, null);
  try {
    const request = JSON.parse(description) as NostrEvent;
    const valid =
      request &&
      request.kind === 9734 &&
      typeof request.pubkey === "string" &&
      verifyEvent(request as NostrToolsEvent);
    return boundedSet(requestCache, receipt.id, valid ? request : null);
  } catch {
    return boundedSet(requestCache, receipt.id, null);
  }
}

/**
 * Receipt amount in sats from the bolt11 invoice; a disagreeing request amount
 * voids it, and the receipt's own `amount` tag is never trusted.
 */
export function receiptAmountSats(receipt: NostrRumor, request: NostrEvent): number {
  const bolt11 = tagValue(receipt, "bolt11");
  if (!bolt11) return 0;
  const { amountMsats } = bolt11Info(bolt11);
  if (amountMsats === null) return 0;
  const requested = Number(request.tags.find((t) => t[0] === "amount")?.[1]);
  if (Number.isFinite(requested) && requested > 0 && requested !== amountMsats) return 0;
  return Math.floor(amountMsats / 1000);
}

/**
 * Kind-9735 receipts for ONE message, as candidates. Dedupes by receipt id AND
 * payment hash; drops mismatched targets and recipients, bad signatures, and
 * inflated amounts. The receipt's author must still be pinned to the
 * recipient's LNURL `nostrPubkey` ({@link ZapProof} `receipt`) before it counts.
 */
export function receiptZapCandidates(receipts: NostrRumor[], targetId: string): ZapCandidate[] {
  const seen = new Set<string>();
  const seenHashes = new Set<string>();
  const out: ZapCandidate[] = [];
  for (const receipt of receipts) {
    if (receipt.kind !== KIND_ZAP_RECEIPT || seen.has(receipt.id)) continue;
    const request = receiptZapRequest(receipt);
    if (!request) continue;
    if (!request.tags.some((t) => t[0] === "e" && t[1] === targetId)) continue;
    const recipient = request.tags.find((t) => t[0] === "p")?.[1];
    if (!recipient || tagValue(receipt, "p") !== recipient) continue;
    const sats = receiptAmountSats(receipt, request);
    if (sats <= 0) continue;
    const { paymentHash } = bolt11Info(tagValue(receipt, "bolt11") ?? "");
    if (paymentHash) {
      if (seenHashes.has(paymentHash)) continue;
      seenHashes.add(paymentHash);
    }
    seen.add(receipt.id);
    out.push({
      target: targetId,
      recipient,
      entry: { id: receipt.id, pubkey: request.pubkey, sats, comment: request.content ?? "", rail: "lightning" },
      proof: { type: "receipt", signer: receipt.pubkey },
    });
  }
  return out;
}

/**
 * Kind-8333 on-chain zaps for ONE message, as candidates. Only structure is
 * checked here: the `amount` tag is the sender's word, so nothing counts until
 * the transaction is fetched ({@link ZapProof} `onchain`). Not deduped by txid
 * either: an event naming someone else's transaction would claim it first;
 * {@link tallyVerifiedZaps} dedupes among the verified.
 */
export function onchainZapCandidates(events: NostrRumor[], targetId: string): ZapCandidate[] {
  const out: ZapCandidate[] = [];
  for (const event of events) {
    if (event.kind !== KIND_ONCHAIN_ZAP) continue;
    if (!event.tags.some((t) => t[0] === "e" && t[1] === targetId)) continue;
    const txid = verifyOnchainZapRumor({ kind: event.kind, tags: event.tags });
    if (!txid) continue;
    const recipient = tagValue(event, "p");
    if (!recipient || recipient === event.pubkey) continue;
    out.push({
      target: targetId,
      recipient,
      entry: { id: event.id, pubkey: event.pubkey, sats: 0, comment: event.content ?? "", rail: "onchain" },
      proof: { type: "onchain", txid, claimedSats: Number(tagValue(event, "amount")), at: event.created_at * 1000 },
    });
  }
  return out;
}

const EMPTY_ENTRIES: ZapEntry[] = [];

/**
 * Tally checked candidates per target. A candidate counts only once verified
 * (an on-chain one with the sats its transaction paid, each transaction once,
 * earliest first); a pending or forged one is left out, and an unverified
 * Lightning one is listed apart, uncounted. With `authorOf`, a zap paying
 * anyone but the zapped message's author is dropped.
 */
export function tallyVerifiedZaps(
  candidates: readonly ZapCandidate[],
  verdictOf: (candidate: ZapCandidate) => ZapVerdict | undefined,
  userPubkey?: string,
  authorOf?: (targetId: string) => string | undefined,
): Map<string, ZapTally> {
  const counted = new Map<string, ZapEntry[]>();
  const unverified = new Map<string, ZapEntry[]>();
  const push = (map: Map<string, ZapEntry[]>, target: string, entry: ZapEntry) => {
    const list = map.get(target);
    if (list) list.push(entry);
    else map.set(target, [entry]);
  };
  const onchain: Array<{ c: ZapCandidate; sats: number; at: number }> = [];
  for (const c of candidates) {
    const author = authorOf?.(c.target);
    if (author && author !== c.recipient) continue;
    const v = verdictOf(c);
    if (!v || v.verdict === "forged") continue;
    if (c.proof.type === "onchain") {
      if (v.verdict === "verified" && v.sats && v.sats > 0) onchain.push({ c, sats: v.sats, at: c.proof.at });
      continue;
    }
    if (v.verdict === "verified") push(counted, c.target, c.entry);
    else push(unverified, c.target, { ...c.entry, sats: 0, unverified: true });
  }
  onchain.sort((a, b) => (a.at !== b.at ? a.at - b.at : a.c.entry.id < b.c.entry.id ? -1 : 1));
  const seenTxids = new Set<string>();
  for (const { c, sats } of onchain) {
    const txid = (c.proof as { txid: string }).txid;
    if (seenTxids.has(txid)) continue;
    seenTxids.add(txid);
    push(counted, c.target, { ...c.entry, sats });
  }
  const out = new Map<string, ZapTally>();
  for (const target of new Set([...counted.keys(), ...unverified.keys()])) {
    const zaps = (counted.get(target) ?? []).sort((a, b) => b.sats - a.sats);
    out.set(target, {
      totalSats: zaps.reduce((sum, z) => sum + z.sats, 0),
      count: zaps.length,
      mine: Boolean(userPubkey && zaps.some((z) => z.pubkey === userPubkey)),
      zaps,
      unverified: unverified.get(target) ?? EMPTY_ENTRIES,
    });
  }
  return out;
}

/**
 * Verify a CORD.md zap rumor (§4): sha256(preimage) = invoice payment hash and
 * `amount` = invoice msats. Returns the payment hash (the fold's dedup key) or
 * null. Channel/epoch binding is the plane decoder's job. Never throws.
 */
export function verifyZapRumor(rumor: {
  kind: number;
  tags: string[][];
}): string | null {
  if (rumor.kind !== KIND_ZAP_RECEIPT) return null;
  const find = (name: string) => rumor.tags.find((t) => t[0] === name)?.[1];
  const bolt11 = find("bolt11");
  const preimage = find("preimage");
  const amount = Number(find("amount"));
  if (!bolt11 || !preimage || !/^[0-9a-f]{64}$/.test(preimage)) return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const { amountMsats, paymentHash } = bolt11Info(bolt11);
  if (!paymentHash || amountMsats === null) return null; // amountless invoices are not zappable
  if (amountMsats !== amount) return null;
  try {
    return bytesToHex(sha256(hexToBytes(preimage))) === paymentHash ? paymentHash : null;
  } catch {
    return null;
  }
}

/** CORD.md zap rumor tags (binding tags added by the send path); `omitTarget` skips `e`. */
export function zapRumorTags(opts: {
  targetId: string;
  targetKind: number;
  recipient: string;
  amountMsats: number;
  bolt11: string;
  preimage: string;
  omitTarget?: boolean;
}): string[][] {
  return [
    ...(opts.omitTarget ? [] : [["e", opts.targetId]]),
    ["p", opts.recipient],
    ["k", String(opts.targetKind)],
    ["amount", String(opts.amountMsats)],
    ["bolt11", opts.bolt11],
    ["preimage", opts.preimage],
  ];
}

/**
 * Check a CORD.md on-chain zap rumor's structure (kind 8333, `i` =
 * `bitcoin:tx:<txid>`, positive `amount`). Returns the txid or null. This
 * proves nothing about the payment: see `verifyOnchainZapTx`. Never throws.
 */
export function verifyOnchainZapRumor(rumor: {
  kind: number;
  tags: string[][];
}): string | null {
  if (rumor.kind !== KIND_ONCHAIN_ZAP) return null;
  const find = (name: string) => rumor.tags.find((t) => t[0] === name)?.[1];
  const i = find("i");
  const amount = Number(find("amount"));
  if (!i || !i.startsWith("bitcoin:tx:")) return null;
  const txid = i.slice("bitcoin:tx:".length);
  if (!/^[0-9a-f]{64}$/.test(txid)) return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return txid;
}
