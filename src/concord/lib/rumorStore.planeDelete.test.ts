// A Chat Plane kind 5 must not reach another plane's rows. CORD-02 places kind 5 on
// the Chat Plane, and Control entities are deleted only by an edition (CORD-03 §2,
// CORD-04 §1), so a staffer's own old editions and Kicks are not theirs to erase
// from other members' devices.
import { IDBFactory } from "fake-indexeddb";
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate, type NostrEvent } from "nostr-tools/pure";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openChatBatch } from "@/concord/lib/chat";
import {
  buildBanlistEdition,
  buildChannelEdition,
  buildGrantEdition,
  buildMetadataEdition,
  buildRoleEdition,
  currentControlWriteGroup,
  foldControlState,
  openControlEditions,
  sealEdition,
  storedControlOf,
  type EntityHead,
  type FoldedControl,
} from "@/concord/lib/control";
import {
  bytesToHex,
  channelGroupKey,
  communityIdOf,
  guestbookGroupKey,
  hex32,
  random32,
  voiceGroupKey,
  voiceMediaKey,
} from "@/concord/lib/derive";
import { parseEdition } from "@/concord/lib/edition";
import { buildKickRumor, sealGuestbook } from "@/concord/lib/guestbook";
import { KIND_DELETE, KIND_SEAL_ENCRYPTED } from "@/concord/lib/kinds";
import { _configureAuthWaitForTests, markControlPlaneStale, openPlaneWraps, sweepControl } from "@/concord/lib/planeSync";
import { ADMIN_ALL, Permissions } from "@/concord/lib/roles";
import { queryPlane, writeOpened, writeRumors } from "@/concord/lib/rumorStore";
import { buildRumor, channelBindingTags, openWrap, sealRumor, wrapSeal } from "@/concord/lib/stream";
import type { Channel, Community } from "@/concord/lib/types";
import { IndexedDBArmadaDB } from "@/lib/db/IndexedDBArmadaDB";
import { NodeSqlDriver } from "@/lib/db/nodeSqlDriver";
import { SqliteArmadaDB } from "@/lib/db/SqliteArmadaDB";
import type { ArmadaDB } from "@/lib/db/types";
import type { NostrRumor } from "@/lib/nostrRumor";

// Every store access goes through `getArmadaDB()`; this hands it the engine under test.
let current: (ArmadaDB & { close(): Promise<void> }) | undefined;
vi.mock("@/lib/db/armadaDB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/armadaDB")>()),
  getArmadaDB: () => current!,
}));

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
_configureAuthWaitForTests({ maxWaitMs: 0 });

/** The web's engine and the one desktop runs (Android and iOS port the latter). */
const engines = [
  { name: "IndexedDB", open: () => new IndexedDBArmadaDB("armada-plane-delete") },
  { name: "SQLite", open: () => new SqliteArmadaDB(new NodeSqlDriver()) },
];

type Person = ReturnType<typeof person>;
function person() {
  const sk = generateSecretKey();
  return { sk, pubkey: getPublicKey(sk), signEvent: async (t: EventTemplate) => finalizeEvent(t, sk) };
}

function channelFor(root: Uint8Array, channelId: Uint8Array, name: string): Channel {
  const stream = { epoch: 0n, group: channelGroupKey(root, channelId, 0) };
  return {
    id: channelId,
    idHex: bytesToHex(channelId),
    name,
    isPrivate: false,
    voice: { room: voiceGroupKey(root, channelId, 0), mediaKey: voiceMediaKey(root, channelId, 0) },
    streams: [stream],
    current: stream,
  };
}

/** `by`'s kind 5 on `channel`'s Chat Plane naming `ids`, as a member's device opens it. */
async function chatDeletion(channel: Channel, by: Person, ids: string[]) {
  const del = buildRumor({
    kind: KIND_DELETE,
    content: "",
    pubkey: by.pubkey,
    ms: Date.now(),
    tags: [...channelBindingTags(channel.idHex, 0n), ...ids.map((id) => ["e", id])],
  });
  const wrap = await wrapSeal(await sealRumor(del, KIND_SEAL_ENCRYPTED, channel.current.group, by), channel.current.group);
  const opened = await openChatBatch([JSON.parse(JSON.stringify(wrap)) as NostrEvent], channel);
  expect(opened).toHaveLength(1);
  return opened;
}

describe.each(engines)("a chat deletion and the other planes ($name)", ({ open }) => {
  beforeAll(() => {
    current = open();
  });
  afterAll(async () => {
    await current?.close();
    current = undefined;
  });

  it("leaves a demoted moderator's Control editions on a member's device", async () => {
    const owner = person(), mallory = person(), helper = person(), spammer = person();
    const ownerSalt = random32(), root = random32();
    const id = communityIdOf(hex32(owner.pubkey), ownerSalt);
    const RELAY = "wss://relay.test";
    const community: Community = {
      id, idHex: bytesToHex(id), owner: owner.pubkey, ownerSalt, root, rootEpoch: 0n,
      heldRoots: [{ epoch: 0n, key: root }], privateChannels: [], relays: [RELAY], name: "",
    };
    const control = currentControlWriteGroup(community);

    // One relay holding every edition, as the sweep reads it.
    const relayEvents: NostrEvent[] = [];
    type Filter = { kinds?: number[]; authors?: string[]; until?: number; since?: number };
    const relay = {
      query: async (filters: Filter[]) => relayEvents
        .filter((e) => filters.some((f) =>
          (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) &&
          (f.until === undefined || e.created_at <= f.until) && (f.since === undefined || e.created_at >= f.since)))
        .sort((a, b) => b.created_at - a.created_at),
    };
    const nostr = { relay: () => relay } as never;

    let at = Math.floor(Date.now() / 1000) - 1000;
    type Edition = ReturnType<typeof parseEdition>;
    const publish = async (rumor: NostrRumor, by: Person): Promise<Edition> => {
      const wrap = await sealEdition(rumor, control, by);
      relayEvents.push(wrap);
      return parseEdition(openWrap(wrap, control));
    };
    const meta = (by: Person, prev?: Edition, cite?: Edition) => ({
      actorPubkey: by.pubkey,
      version: prev ? prev.version + 1n : 1n,
      ...(prev ? { prevHash: prev.selfHash } : {}),
      createdAtSecs: at++,
      ...(cite ? { authority: { entityId: cite.entityId, version: cite.version, editionHash: cite.selfHash } } : {}),
    });

    // The owner sets up the Community and makes Mallory an admin.
    const adminRole = bytesToHex(random32()), helperRole = bytesToHex(random32()), channelId = random32();
    await publish(buildMetadataEdition(id, { name: "Town", relays: [RELAY] }, meta(owner)), owner);
    await publish(buildRoleEdition({ roleId: adminRole, name: "Admin", position: 1, permissions: ADMIN_ALL, scope: { kind: "server" }, color: 0 }, meta(owner)), owner);
    await publish(buildRoleEdition({ roleId: helperRole, name: "Helper", position: 5, permissions: Permissions.KICK | Permissions.MANAGE_MESSAGES, scope: { kind: "server" }, color: 0 }, meta(owner)), owner);
    const malloryGrant = await publish(buildGrantEdition(id, { member: mallory.pubkey, roleIds: [adminRole] }, meta(owner)), owner);

    // Mallory, doing the job: a Channel, a moderator, a ban.
    const byMallory = [
      await publish(buildChannelEdition(channelId, { name: "announcements", private: false } as never, meta(mallory, undefined, malloryGrant)), mallory),
      await publish(buildGrantEdition(id, { member: helper.pubkey, roleIds: [helperRole] }, meta(mallory, undefined, malloryGrant)), mallory),
      await publish(buildBanlistEdition(id, [spammer.pubkey], meta(mallory, undefined, malloryGrant)), mallory),
    ];

    // A member's device folds with floors, as ControlFoldEntry does.
    const floors = new Map<string, EntityHead>();
    let last: FoldedControl | undefined;
    const fold = async () => {
      const f = foldControlState(
        openControlEditions(await queryPlane(community.idHex, "control")),
        id, owner.pubkey, new Map(floors), undefined, storedControlOf(last),
      );
      for (const [k, h] of f.heads) floors.set(k, h);
      last = f;
      return f;
    };
    const view = (f: FoldedControl) => ({
      channels: [...f.channels.values()].map((c) => c.name),
      helperRoles: f.roster.grants.find((g) => g.member === helper.pubkey)?.roleIds ?? [],
      spammerBanned: f.banned.has(spammer.pubkey),
      incomplete: f.incomplete.length,
    });
    // A device holding no floors, such as one that joined later.
    const freshFold = async () => foldControlState(openControlEditions(await queryPlane(community.idHex, "control")), id, owner.pubkey);
    const storedIds = async () => (await queryPlane(community.idHex, "control")).map((e) => e.rumorId).sort();

    await sweepControl(nostr, community);
    await fold();
    // The owner takes Mallory's role away.
    await publish(buildGrantEdition(id, { member: mallory.pubkey, roleIds: [] }, meta(owner, malloryGrant)), owner);
    markControlPlaneStale(community);
    await sweepControl(nostr, community);
    const demoted = view(await fold());
    const demotedFresh = view(await freshFold());
    const held = await storedIds();
    expect(held).toEqual(expect.arrayContaining(byMallory.map((e) => bytesToHex(e.rumorId))));
    expect(demoted.incomplete).toBe(0);

    // Mallory, now an ordinary member, posts one chat deletion naming her old editions.
    const channel = channelFor(root, channelId, "announcements");
    await writeRumors(community.idHex, await chatDeletion(channel, mallory, byMallory.map((e) => bytesToHex(e.rumorId))));

    expect.soft(await storedIds()).toEqual(held);
    expect.soft(view(await fold())).toEqual(demoted);
    expect.soft(view(await freshFold())).toEqual(demotedFresh);

    // The relays still hold every edition; the exhaustive read a Refounding starts with
    // must leave the device whole.
    markControlPlaneStale(community);
    await sweepControl(nostr, community, { exhaustive: true });
    expect.soft(await storedIds()).toEqual(held);
  }, 30_000);

  it("leaves a moderator's Kick in the Guestbook when they delete it from chat", async () => {
    const mallory = person(), spammer = person();
    const communityId = random32(), root = random32();
    const cid = bytesToHex(communityId);
    const guestbook = guestbookGroupKey(root, communityId, 0);
    const kick = openPlaneWraps([await sealGuestbook(buildKickRumor(mallory.pubkey, spammer.pubkey, Date.now()), guestbook, mallory)], [guestbook]);
    expect(kick).toHaveLength(1);
    await writeOpened(cid, kick, "guestbook");
    expect((await queryPlane(cid, "guestbook")).map((e) => e.rumorId)).toEqual([kick[0].rumorId]);

    const channel = channelFor(root, random32(), "general");
    await writeRumors(cid, await chatDeletion(channel, mallory, [kick[0].rumorId]));

    expect((await queryPlane(cid, "guestbook")).map((e) => e.rumorId)).toEqual([kick[0].rumorId]);
  });
});
