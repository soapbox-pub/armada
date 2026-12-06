import { describe, expect, it } from "vitest";

import { sealChannelMetadata } from "@/concord/lib/channelSeal";
import { readChannelContent } from "@/concord/lib/control";
import { accessDeliveryAdmits, accessKeyRefuted, compactDeliveryFor, parseDelivery, type AccessFold } from "@/concord/lib/delivery";
import { bytesToHex, hex32, historyScope } from "@/concord/lib/derive";
import { historyLocator, parseHistoryDelivery } from "@/concord/lib/history";
import { KIND_REKEY, KIND_SEAL_ENCRYPTED } from "@/concord/lib/kinds";
import { myLocator } from "@/concord/lib/rekey";
import type { OpenedEvent } from "@/concord/lib/stream";
import { EVERYONE_DEFAULT, Permissions, type Role } from "@/concord/lib/roles";

const OWNER = "aa".repeat(32);
const ADMIN = "bb".repeat(32);
const ME = "cc".repeat(32);
const PEER = "dd".repeat(32);
const STRANGER = "ef".repeat(32);
const CH = "ee".repeat(32);

const access: Role = { roleId: "access", name: "Readers", position: 9, permissions: 0n, scope: { kind: "server" }, color: 0 };
const staff: Role = { roleId: "staff", name: "Admin", position: 1, permissions: Permissions.MANAGE_CHANNELS, scope: { kind: "server" }, color: 0 };

const fold = (banned: string[] = []): AccessFold => ({
  ownerHex: OWNER,
  banned: new Set(banned),
  roster: {
    everyone: EVERYONE_DEFAULT,
    roles: [access, staff],
    overwrites: [{ scope: CH, target: { kind: "role", id: "access" }, allow: Permissions.VIEW_CHANNEL, deny: 0n }],
    grants: [
      { member: ME, roleIds: ["access"] },
      { member: PEER, roleIds: ["access"] },
      { member: ADMIN, roleIds: ["staff"] },
    ],
  },
});

const realKey = hex32("5".repeat(64));
const sealedAt = (epoch: bigint) => {
  const s = readChannelContent(sealChannelMetadata({ name: "general", private: true }, realKey, hex32(CH), epoch, undefined))!.sealed!;
  return { ...s, prevHex: undefined };
};

describe("accessDeliveryAdmits (CORD-03 §5)", () => {
  it("takes the sealed epoch from any trusted deliverer", () => {
    for (const from of [PEER, ADMIN, OWNER]) expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, ME, from, 3n)).toBe(true);
  });

  it("takes the epoch past the seal from the owner or a manager, and leaves a peer's for later", () => {
    expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, ME, OWNER, 4n)).toBe(true);
    expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, ME, ADMIN, 4n)).toBe(true);
    expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, ME, PEER, 4n)).toBe(false);
  });

  it("refuses an epoch outside the walk, an untrusted or banned deliverer, and a reader who can't view", () => {
    expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, ME, ADMIN, 2n)).toBe(false);
    expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, ME, ADMIN, 5n)).toBe(false);
    expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, ME, STRANGER, 3n)).toBe(false);
    expect(accessDeliveryAdmits(fold([PEER]), sealedAt(3n), CH, ME, PEER, 3n)).toBe(false);
    expect(accessDeliveryAdmits(fold(), sealedAt(3n), CH, STRANGER, ADMIN, 3n)).toBe(false);
  });

  it("walks from epoch 0 for an unsealed Channel, peers included", () => {
    expect(accessDeliveryAdmits(fold(), undefined, CH, ME, PEER, 0n)).toBe(true);
    expect(accessDeliveryAdmits(fold(), undefined, CH, ME, PEER, 1n)).toBe(true);
    expect(accessDeliveryAdmits(fold(), undefined, CH, ME, PEER, 2n)).toBe(false);
  });
});

describe("accessKeyRefuted", () => {
  it("refutes a key at the sealed epoch that doesn't open the seal, and nothing else", () => {
    expect(accessKeyRefuted(sealedAt(3n), CH, 3n, realKey)).toBe(false);
    expect(accessKeyRefuted(sealedAt(3n), CH, 3n, hex32("6".repeat(64)))).toBe(true);
    // Past the seal nothing can refute it; admission decides who is believed.
    expect(accessKeyRefuted(sealedAt(3n), CH, 4n, hex32("6".repeat(64)))).toBe(false);
    expect(accessKeyRefuted(undefined, CH, 0n, hex32("6".repeat(64)))).toBe(false);
  });
});

describe("compactDeliveryFor", () => {
  const me = "aa".repeat(32);
  const deliverer = "bb".repeat(32);
  const other = "cc".repeat(32);
  const channelIdHex = "dd".repeat(32);
  const opened = (tags: string[][], blobs: Array<{ locator: string; wrapped: string }>, kind = KIND_REKEY): OpenedEvent =>
    ({ rumorId: "ee".repeat(32), author: deliverer, kind, content: JSON.stringify(blobs), tags, ms: 1_000, createdAt: 1, sealKind: KIND_SEAL_ENCRYPTED }) as OpenedEvent;

  it("keeps every locator but only my ciphertext, and still parses as the same delivery", () => {
    const mine = myLocator(deliverer, me, channelIdHex, 3n);
    const theirs = myLocator(deliverer, other, channelIdHex, 3n);
    const tags = [["scope", channelIdHex], ["newepoch", "3"], ["delivery", "access"], ["cert", other, "f".repeat(128)]];
    const full = opened(tags, [{ locator: theirs, wrapped: "THEIRS" }, { locator: mine, wrapped: "MINE" }]);
    const compact = compactDeliveryFor(full, me);
    expect(compact.content.length).toBeLessThan(full.content.length);
    const d = parseDelivery(compact)!;
    expect(d.blobs.map((b) => b.locator)).toEqual([theirs, mine]);
    expect(d.blobs.find((b) => b.locator === mine)?.wrapped).toBe("MINE");
    expect(d.blobs.find((b) => b.locator === theirs)?.wrapped).toBe("");
    // What the duties judge on: the other member is still seen as served, and their certificate kept.
    expect(d.blobs.some((b) => b.locator === myLocator(deliverer, other, channelIdHex, 3n))).toBe(true);
    expect(d.certs).toEqual([[other, "f".repeat(128)]]);
    expect(compact.tags).toBe(full.tags);
  });

  it("keeps my blob of a history delivery, whose locator is under the history scope", () => {
    const scope = bytesToHex(historyScope(hex32(channelIdHex)));
    const mine = historyLocator(deliverer, me, channelIdHex, 2n);
    const tags = [["scope", scope], ["newepoch", "2"], ["delivery", "history"]];
    const compact = compactDeliveryFor(opened(tags, [{ locator: mine, wrapped: "MINE" }, { locator: "11".repeat(32), wrapped: "X" }]), me);
    expect(parseHistoryDelivery(compact, channelIdHex)?.blobs.find((b) => b.locator === mine)?.wrapped).toBe("MINE");
  });

  it("returns what isn't a well-formed delivery, or has nothing to drop, as it is", () => {
    const mine = myLocator(deliverer, me, channelIdHex, 3n);
    const onlyMine = opened([["scope", channelIdHex], ["newepoch", "3"]], [{ locator: mine, wrapped: "MINE" }]);
    expect(compactDeliveryFor(onlyMine, me)).toBe(onlyMine);
    const badScope = opened([["scope", "zz"], ["newepoch", "3"]], [{ locator: "11".repeat(32), wrapped: "X" }]);
    expect(compactDeliveryFor(badScope, me)).toBe(badScope);
    const notJson = { ...onlyMine, content: "not json" };
    expect(compactDeliveryFor(notJson, me)).toBe(notJson);
    const chat = opened([["scope", channelIdHex], ["newepoch", "3"]], [{ locator: "11".repeat(32), wrapped: "X" }], 9);
    expect(compactDeliveryFor(chat, me)).toBe(chat);
  });
});

