import { useNostr } from "@nostrify/react";
import { type QueryClient, useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import type { NostrEvent, NostrMetadata } from "@nostrify/nostrify";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useEsploraApis } from "@/hooks/useEsploraApis";
import { authorQueryKey, metadataSchema, type AuthorResult } from "@/lib/authorCache";
import { validateBitcoinAddress } from "@/lib/bitcoinAddress";
import { findBitcoinTarget, findLightningTarget, PAYMENT_TARGETS_KIND, parsePaymentTargets } from "@/lib/paymentTargets";
import { checkInvoicePayee, checkReceiptSigner, verifyOnchainZapTx, type LightningSource, type RecipientWallets } from "@/lib/zapVerify";
import { tallyVerifiedZaps, type ZapCandidate, type ZapTally, type ZapVerdict } from "@/lib/zaps";

type Pool = ReturnType<typeof useNostr>["nostr"];

/** A recipient's lightning addresses (kind 0, NIP-A3 target) and plain bitcoin target. */
async function fetchRecipientWallets(
  nostr: Pool,
  queryClient: QueryClient,
  pubkey: string,
  signal: AbortSignal,
): Promise<RecipientWallets> {
  let events: NostrEvent[] = [];
  try {
    events = await nostr.query(
      [
        { kinds: [0], authors: [pubkey], limit: 1 },
        { kinds: [PAYMENT_TARGETS_KIND], authors: [pubkey], limit: 1 },
      ],
      { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
    );
  } catch {
    // Relays unreachable: fall back to the cached profile.
  }
  const newest = (kind: number) =>
    events.filter((e) => e.kind === kind && e.pubkey === pubkey).sort((a, b) => b.created_at - a.created_at)[0];

  let metadata: NostrMetadata | undefined;
  const profile = newest(0);
  if (profile) {
    try {
      metadata = metadataSchema.parse(profile.content);
    } catch {
      // Unparseable profile: no lightning address from it.
    }
  }
  metadata ??= queryClient.getQueryData<AuthorResult>(authorQueryKey(pubkey))?.metadata;

  const targets = parsePaymentTargets(newest(PAYMENT_TARGETS_KIND));
  const lightning: LightningSource[] = [];
  const override = findLightningTarget(targets)?.authority.trim();
  if (override) lightning.push(/^lnurl1/i.test(override) ? { lud06: override } : { lud16: override });
  if (metadata?.lud16 || metadata?.lud06) lightning.push({ lud16: metadata.lud16, lud06: metadata.lud16 ? undefined : metadata.lud06 });
  const bitcoin = findBitcoinTarget(targets)?.authority.trim();
  return { lightning, bitcoin: bitcoin && validateBitcoinAddress(bitcoin) ? [bitcoin] : [] };
}

async function checkCandidate(
  c: ZapCandidate,
  nostr: Pool,
  queryClient: QueryClient,
  esploraApis: string[],
  signal: AbortSignal,
): Promise<ZapVerdict> {
  const wallets = await queryClient.fetchQuery({
    queryKey: ["zap-recipient-wallets", c.recipient],
    queryFn: ({ signal: s }) => fetchRecipientWallets(nostr, queryClient, c.recipient, s),
    staleTime: 5 * 60_000,
  });
  switch (c.proof.type) {
    case "receipt":
      return { verdict: await checkReceiptSigner(c.proof.signer, wallets) };
    case "invoice":
      return { verdict: await checkInvoicePayee(c.proof.bolt11, wallets) };
    case "onchain": {
      const sats = await verifyOnchainZapTx({
        txid: c.proof.txid,
        sender: c.entry.pubkey,
        recipient: c.recipient,
        claimedSats: c.proof.claimedSats,
        wallets,
        esploraApis,
        signal,
      });
      return sats === null ? { verdict: "forged" } : { verdict: "verified", sats };
    }
  }
}

function dataOf(results: Array<{ data?: ZapVerdict }>): Array<ZapVerdict | undefined> {
  return results.map((r) => r.data);
}

/** Built outside the component so a cached queryFn holds only its own inputs. */
function verifyQuery(c: ZapCandidate, nostr: Pool, queryClient: QueryClient, esploraApis: string[]) {
  return {
    queryKey: [
      "zap-verify",
      c.proof.type,
      c.entry.id,
      c.entry.pubkey,
      c.recipient,
      c.proof.type === "onchain" ? c.proof.txid : c.proof.type === "receipt" ? c.proof.signer : c.proof.bolt11,
      c.proof.type === "onchain" ? esploraApis : null,
    ],
    queryFn: ({ signal }: { signal: AbortSignal }) => checkCandidate(c, nostr, queryClient, esploraApis, signal),
    staleTime: Infinity,
    retry: 1,
  };
}

/**
 * Tally zap candidates once each is checked against what it claims to have
 * paid (`@/lib/zapVerify`): a receipt's signer, a Concord zap's invoice, an
 * on-chain zap's transaction. Until then a zap isn't shown or counted.
 * `authorOf` names each target's author, when known, whom the zap must pay.
 */
export function useVerifiedZapTallies(
  candidates: readonly ZapCandidate[],
  authorOf?: (targetId: string) => string | undefined,
): Map<string, ZapTally> {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();
  const esploraApis = useEsploraApis();

  const verdicts = useQueries({
    queries: candidates.map((c) => verifyQuery(c, nostr, queryClient, esploraApis)),
    combine: dataOf,
  });

  // Recompute only when a verdict changes, not on every query state tick.
  const verdictKey = verdicts.map((v) => (v ? `${v.verdict}:${v.sats ?? ""}` : "")).join(",");
  return useMemo(() => {
    const byId = new Map<string, ZapVerdict | undefined>();
    candidates.forEach((c, i) => byId.set(c.entry.id, verdicts[i]));
    return tallyVerifiedZaps(candidates, (c) => byId.get(c.entry.id), user?.pubkey, authorOf);
    // `verdicts` is read through `verdictKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, verdictKey, user?.pubkey, authorOf]);
}
