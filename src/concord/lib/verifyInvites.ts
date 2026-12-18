import type { NostrEvent } from "@nostrify/nostrify";

import { t } from "@/i18n";
import {
  BridgeApiError,
  bridgeToken,
  connectDiscord,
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
 * holds the key that posts to such a community's Control Plane.
 */
export async function verifyInvites(community: { idHex: string; owner: string }, signer: TemplateSigner): Promise<void> {
  const owed = await findOwed(community.idHex);
  const offer = await getAnchorTemplate(owed.importId);
  if (!offer.template) return;
  const author = (JSON.parse(offer.template.content) as { pubkey?: string }).pubkey;
  if (author?.toLowerCase() !== community.owner.toLowerCase()) {
    throw new Error(t({ id: "verifyInvites.notOwner", defaultMessage: "Only this community's owner can sign its details." }));
  }
  await deliverAnchor(owed.importId, await signer.signEvent(offer.template));
}

/** The import behind this community under the portal session, signing in to Discord first when there is none. */
async function findOwed(communityIdHex: string): Promise<AnchorOwed> {
  if (!bridgeToken()) await connectDiscord();
  let imports: AnchorOwed[];
  try {
    imports = (await getAnchorsOwed()).imports;
  } catch (e) {
    if (!(e instanceof BridgeApiError && e.status === 401)) throw e;
    await connectDiscord();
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
