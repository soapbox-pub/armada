import type { NostrEvent } from "@nostrify/nostrify";
import { getEventHash } from "nostr-tools/pure";

import { bytesToHex } from "@/concord/lib/derive";
import { parseEdition } from "@/concord/lib/edition";
import { KIND_CONTROL, KIND_SEAL_PLAINTEXT, VSK_METADATA } from "@/concord/lib/kinds";
import { t } from "@/i18n";
import {
  BridgeApiError,
  bridgeToken,
  deliverAnchor,
  getAnchorsOwed,
  getAnchorTemplate,
  setBridgeToken,
  type AnchorOwed,
  type OwnerSignTemplate,
} from "@/lib/bridgeApi";

interface TemplateSigner {
  signEvent(template: OwnerSignTemplate["template"]): Promise<NostrEvent>;
}

/**
 * Have the Discord bridge portal publish the owner's signed community details.
 * A joining client authenticates an invite's root by an owner-signed metadata
 * edition on the Control Plane (CORD-05 §1), and communities the portal
 * imported before it asked owners for one hold only its own, so their invites
 * read as forged. The owner signs here, with their own signer; only the portal
 * holds the key that posts to such a community's Control Plane. `signIn` is
 * called where the portal doesn't know them yet.
 */
export async function verifyInvites(
  community: { idHex: string; owner: string },
  head: MetadataHead,
  signer: TemplateSigner,
  signIn: () => Promise<void>,
): Promise<void> {
  const owed = await findOwed(community.idHex, signIn);
  const offer = await getAnchorTemplate(owed.importId);
  if (!offer.template) return;
  checkAnchorTemplate(offer.template, community, head);
  await deliverAnchor(owed.importId, await signer.signEvent(offer.template));
}

/** The community's metadata head as the owner's own client folds it. */
export interface MetadataHead {
  version: bigint;
  hash: Uint8Array;
  content: string;
}

/**
 * Throws unless `template` is exactly what the prompt asks the owner to sign:
 * the plaintext seal (CORD-02 §5) of their own metadata edition for this
 * Community, one version past the head they hold and citing it, its content
 * that head's unchanged. The portal returns the signed event and can publish
 * it, so anything else (a kind 0 or 3, a seal over a Grant or the Banlist)
 * would be the owner's key signing for whoever controls the portal.
 */
export function checkAnchorTemplate(template: OwnerSignTemplate["template"], community: { idHex: string; owner: string }, head: MetadataHead): void {
  const refuse = () =>
    new Error(
      t({
        id: "verifyInvites.unexpectedTemplate",
        defaultMessage: "The bridge portal asked for a signature on something other than this community's details, so nothing was signed.",
      }),
    );
  if (template.kind !== KIND_SEAL_PLAINTEXT || template.tags.length !== 0) throw refuse();
  let rumor: { id?: unknown; pubkey: string; kind: number; created_at: number; tags: string[][]; content: string };
  try {
    rumor = JSON.parse(template.content);
  } catch {
    throw refuse();
  }
  const shaped =
    typeof rumor?.pubkey === "string" &&
    typeof rumor.kind === "number" &&
    Number.isSafeInteger(rumor.created_at) &&
    typeof rumor.content === "string" &&
    Array.isArray(rumor.tags) &&
    rumor.tags.every((tag) => Array.isArray(tag) && tag.every((v) => typeof v === "string"));
  if (!shaped || rumor.kind !== KIND_CONTROL) throw refuse();
  if (rumor.pubkey.toLowerCase() !== community.owner.toLowerCase()) {
    throw new Error(t({ id: "verifyInvites.notOwner", defaultMessage: "Only this community's owner can sign its details." }));
  }
  const id = getEventHash({ pubkey: rumor.pubkey, kind: rumor.kind, created_at: rumor.created_at, tags: rumor.tags, content: rumor.content });
  if (rumor.id !== undefined && rumor.id !== id) throw refuse();
  let edition;
  try {
    edition = parseEdition({ rumorId: id, author: rumor.pubkey, kind: rumor.kind, content: rumor.content, tags: rumor.tags, ms: rumor.created_at * 1000, createdAt: rumor.created_at, sealKind: KIND_SEAL_PLAINTEXT });
  } catch {
    throw refuse();
  }
  const extendsHead =
    edition.vsk === VSK_METADATA &&
    bytesToHex(edition.entityId) === community.idHex.toLowerCase() &&
    edition.version === head.version + 1n &&
    edition.prevHash !== undefined &&
    bytesToHex(edition.prevHash) === bytesToHex(head.hash) &&
    edition.content === head.content;
  if (!extendsHead) throw refuse();
}

/** The import behind this community under the portal session, signing in to Discord first when there is none. */
async function findOwed(communityIdHex: string, signIn: () => Promise<void>): Promise<AnchorOwed> {
  if (!bridgeToken()) await signIn();
  let imports: AnchorOwed[];
  try {
    imports = (await getAnchorsOwed()).imports;
  } catch (e) {
    if (!(e instanceof BridgeApiError && e.status === 401)) throw e;
    await signIn();
    imports = (await getAnchorsOwed()).imports;
  }
  const owed = imports.find((i) => i.communityId?.toLowerCase() === communityIdHex.toLowerCase());
  if (owed) return owed;
  // Another Discord account may have imported it: the next try signs in afresh.
  setBridgeToken(null);
  throw new Error(
    t({
      id: "verifyInvites.notFound",
      defaultMessage: "The bridge portal has nothing to sign for this community under that Discord account. Try again with the account that imported it.",
    }),
  );
}
