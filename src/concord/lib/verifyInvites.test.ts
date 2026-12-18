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
  connectDiscord: api.connect,
  getAnchorsOwed: api.owed,
  getAnchorTemplate: api.template,
  deliverAnchor: api.deliver,
}));

import { BridgeApiError } from "@/lib/bridgeApi";

import { verifyInvites } from "./verifyInvites";

const OWNER = "aa".repeat(32);
const CID = "cc".repeat(32);
const community = { idHex: CID, owner: OWNER };
const template = { kind: 20014, content: JSON.stringify({ pubkey: OWNER, kind: 3308 }), tags: [], created_at: 1 };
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
    await verifyInvites(community, signer);
    expect(api.connect).toHaveBeenCalledOnce();
    expect(signer.signEvent).toHaveBeenCalledWith(template);
    expect(api.deliver).toHaveBeenCalledWith("imp", signed);
  });

  it("signs nothing when the portal finds the details already signed", async () => {
    api.token = "held";
    api.template.mockResolvedValue({ anchored: true });
    await verifyInvites(community, signer);
    expect(api.connect).not.toHaveBeenCalled();
    expect(signer.signEvent).not.toHaveBeenCalled();
    expect(api.deliver).not.toHaveBeenCalled();
  });

  it("signs in again when the portal session has expired", async () => {
    api.token = "stale";
    api.owed.mockRejectedValueOnce(new BridgeApiError("expired", 401));
    await verifyInvites(community, signer);
    expect(api.connect).toHaveBeenCalledOnce();
    expect(api.deliver).toHaveBeenCalledOnce();
  });

  it("asks for the importing Discord account when this one imported nothing here", async () => {
    api.token = "held";
    api.owed.mockResolvedValue({ imports: [{ importId: "other", communityName: "Elsewhere", communityId: "dd".repeat(32) }] });
    await expect(verifyInvites(community, signer)).rejects.toThrow(/account that imported it/);
    expect(api.token, "the next try signs in afresh").toBeNull();
    expect(signer.signEvent).not.toHaveBeenCalled();
  });

  it("never signs details authored as anyone but the owner", async () => {
    api.token = "held";
    api.template.mockResolvedValue({ template: { ...template, content: JSON.stringify({ pubkey: "bb".repeat(32) }) } });
    await expect(verifyInvites(community, signer)).rejects.toThrow(/owner/);
    expect(signer.signEvent).not.toHaveBeenCalled();
  });
});
