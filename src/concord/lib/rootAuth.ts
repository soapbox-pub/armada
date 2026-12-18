import { bytesToHex } from "@/concord/lib/derive";
import type { ParsedEdition } from "@/concord/lib/edition";
import { VSK_METADATA } from "@/concord/lib/kinds";

/** Whether a bundle's root is the Community's own (CORD-05 §1). */
export type RootVerdict = "anchored" | "forged" | "unread";

/**
 * Whether the editions opened at a bundle's Control Plane vouch for its root
 * (CORD-05 §1, Vector `verify_owner_root_and_reconcile`). At epoch 0 that is
 * the owner's metadata edition, at the Community's own coordinate. On a
 * rotated plane, where compaction may leave no owner-signed metadata head, it
 * is a metadata edition there and any owner-signed edition. A forger can
 * produce neither under a root of their own. The verdict is drawn from
 * absence, so it is `forged` only for a plane read whole; nothing opened is
 * `unread`, and the join waits.
 */
export function rootVerdict(
  editions: readonly ParsedEdition[],
  community: { idHex: string; owner: string; rootEpoch: bigint },
  readWhole: boolean,
): RootVerdict {
  if (editions.length === 0) return "unread";
  const owner = community.owner.toLowerCase();
  const id = community.idHex.toLowerCase();
  const owned = (e: ParsedEdition) => e.author.toLowerCase() === owner;
  const metadata = (e: ParsedEdition) => e.vsk === VSK_METADATA && bytesToHex(e.entityId) === id;
  const anchored = community.rootEpoch === 0n
    ? editions.some((e) => metadata(e) && owned(e))
    : editions.some(metadata) && editions.some(owned);
  if (anchored) return "anchored";
  return readWhole ? "forged" : "unread";
}
