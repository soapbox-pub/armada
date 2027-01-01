import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  token: null as string | null,
  connect: vi.fn(async () => {
    api.token = "fresh";
  }),
  owed: vi.fn(),
  template: vi.fn(),
  deliver: vi.fn(async () => ({ anchored: true })),
}));
vi.mock("@/lib/bridgeApi", async (orig) => ({
  ...(await orig<typeof import("@/lib/bridgeApi")>()),
  bridgeToken: () => api.token,
  setBridgeToken: (token: string | null) => {
    api.token = token;
  },
  getAnchorsOwed: api.owed,
  getAnchorTemplate: api.template,
  deliverAnchor: api.deliver,
}));

import { buildGrantEdition, buildMetadataEdition } from "@/concord/lib/control";
import { hexToBytes } from "@noble/hashes/utils.js";
import { BridgeApiError } from "@/lib/bridgeApi";

import { verifyInvites, type MetadataHead } from "./verifyInvites";

const OWNER = "aa".repeat(32);
const CID = "cc".repeat(32);
const community = { idHex: CID, owner: OWNER };
const metadata = { name: "Park", relays: ["wss://relay.test"] };
/** The metadata head the owner's client holds. */
const head: MetadataHead = { version: 1n, hash: hexToBytes("11".repeat(32)), content: JSON.stringify(metadata) };
/** A plaintext seal of `rumor`, as the portal sends it to sign. */
const sealOf = (rumor: object, over: object = {}) => ({ kind: 20014, content: JSON.stringify(rumor), tags: [] as string[][], created_at: 1, ...over });
/** What the portal builds: the owner's edition of the head's details, one version on. */
const anchor = (meta: object = metadata, o: { version?: bigint; prevHash?: Uint8Array; actor?: string; cid?: string } = {}) =>
  buildMetadataEdition(hexToBytes(o.cid ?? CID), meta as typeof metadata, { actorPubkey: o.actor ?? OWNER, version: o.version ?? 2n, prevHash: o.prevHash ?? head.hash });
const template = sealOf(anchor());
const signed = { ...template, id: "e".repeat(64), pubkey: OWNER, sig: "f".repeat(128) };
const signer = { signEvent: vi.fn(async () => signed) };

beforeEach(() => {
  api.token = null;
  vi.clearAllMocks();
  api.owed.mockResolvedValue({ imports: [{ importId: "imp", communityName: "Park", communityId: CID }] });
  api.template.mockResolvedValue({ template });
});

describe("verifyInvites", () => {
  it("signs in to Discord, finds the community's import, and hands the portal the owner's signature", async () => {
    await verifyInvites(community, head, signer, api.connect);
    expect(api.connect).toHaveBeenCalledOnce();
    expect(signer.signEvent).toHaveBeenCalledWith(template);
    expect(api.deliver).toHaveBeenCalledWith("imp", signed);
  });

  it("signs nothing when the portal finds the details already signed", async () => {
    api.token = "held";
    api.template.mockResolvedValue({ anchored: true });
    await verifyInvites(community, head, signer, api.connect);
    expect(api.connect).not.toHaveBeenCalled();
    expect(signer.signEvent).not.toHaveBeenCalled();
    expect(api.deliver).not.toHaveBeenCalled();
  });

  it("signs in again when the portal session has expired", async () => {
    api.token = "stale";
    api.owed.mockRejectedValueOnce(new BridgeApiError("expired", 401));
    await verifyInvites(community, head, signer, api.connect);
    expect(api.connect).toHaveBeenCalledOnce();
    expect(api.deliver).toHaveBeenCalledOnce();
  });

  it("asks for the importing Discord account when this one imported nothing here", async () => {
    api.token = "held";
    api.owed.mockResolvedValue({ imports: [{ importId: "other", communityName: "Elsewhere", communityId: "dd".repeat(32) }] });
    await expect(verifyInvites(community, head, signer, api.connect)).rejects.toThrow(/account that imported it/);
    expect(api.token, "the next try signs in afresh").toBeNull();
    expect(signer.signEvent).not.toHaveBeenCalled();
  });

  it("never signs details authored as anyone but the owner", async () => {
    api.token = "held";
    api.template.mockResolvedValue({ template: sealOf(anchor(metadata, { actor: "bb".repeat(32) })) });
    await expect(verifyInvites(community, head, signer, api.connect)).rejects.toThrow(/owner/);
    expect(signer.signEvent).not.toHaveBeenCalled();
  });

  it("signs nothing but this community's details, one version past the head and unchanged", async () => {
    api.token = "held";
    const rumor = anchor();
    const refused = {
      "a follow list": { kind: 3, content: "", tags: [["p", "bb".repeat(32)]], created_at: 1 },
      "a profile": { kind: 0, content: JSON.stringify({ pubkey: OWNER, name: "x" }), tags: [], created_at: 1 },
      "a seal carrying tags": sealOf(rumor, { tags: [["p", "bb".repeat(32)]] }),
      "an encrypted seal": sealOf(rumor, { kind: 20013 }),
      "a Grant": sealOf(buildGrantEdition(hexToBytes(CID), { member: "bb".repeat(32), roleIds: ["r"] }, { actorPubkey: OWNER, version: 1n })),
      "another community's details": sealOf(anchor(metadata, { cid: "dd".repeat(32) })),
      "changed details": sealOf(anchor({ ...metadata, name: "Not the park" })),
      "a version that skips the head": sealOf(anchor(metadata, { version: 3n })),
      "an edition not citing the head": sealOf(anchor(metadata, { prevHash: hexToBytes("22".repeat(32)) })),
      "a rumor whose id isn't its own": sealOf({ ...rumor, id: "ee".repeat(32) }),
      "content that isn't a rumor": sealOf({ pubkey: OWNER, kind: 3308 }),
    };
    for (const [what, bad] of Object.entries(refused)) {
      api.template.mockResolvedValue({ template: bad });
      await expect(verifyInvites(community, head, signer, api.connect), what).rejects.toThrow();
    }
    expect(signer.signEvent).not.toHaveBeenCalled();
    expect(api.deliver).not.toHaveBeenCalled();
  });
});
