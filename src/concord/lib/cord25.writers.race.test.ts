/**
 * Two adoptions of the same writer delivery in flight at once (every relay's page
 * hands it over): one whose signer fails after the other has stored the key must
 * not write the key away again.
 */
import { IDBFactory } from "fake-indexeddb";
import { decrypt as nip44Decrypt, getConversationKey } from "nostr-tools/nip44";
import type { NostrEvent } from "nostr-tools/pure";
import { expect, it } from "vitest";

import { foldControlState, openControlWraps } from "@/concord/lib/control";
import { accessPlane, parseDelivery, type ParsedDelivery } from "@/concord/lib/delivery";
import { bytesToHex, controlGroupKey, hex32 } from "@/concord/lib/derive";
import { openWrap } from "@/concord/lib/stream";
import type { Community } from "@/concord/lib/types";
import { adoptWriterDeliveries, canPostIn, usableWriter, writerKeysReady } from "@/concord/lib/writerKeys";

import actors from "./fixtures/cord25/writers.actors.json";
import fixture from "./fixtures/cord25/writers.json";

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();

it("keeps a key another adoption stored while this one awaited a failing signer", async () => {
  const c = fixture.community;
  const community = {
    id: hex32(c.id),
    idHex: c.id,
    owner: c.owner,
    root: hex32(c.root),
    rootEpoch: BigInt(c.root_epoch),
    heldRoots: [{ epoch: BigInt(c.root_epoch), key: hex32(c.root) }],
    privateChannels: [],
    relays: [],
    name: "",
    ownerSalt: new Uint8Array(32),
  } as Community;
  const events = fixture.events as unknown as NostrEvent[];
  const read = controlGroupKey(hex32(c.root), hex32(c.id), BigInt(c.root_epoch));
  const folded = foldControlState(openControlWraps(events, [{ pk: c.control_pk!, get convKey() { return read.convKey; }, restricted: true }]), hex32(c.id), c.owner);
  const plane = accessPlane(community, hex32(actors.general));
  const deliveries = events
    .filter((e) => e.pubkey === plane.pk)
    .map((e) => parseDelivery(openWrap(e, plane)))
    .filter((d): d is ParsedDelivery => d !== undefined);
  const memberSk = hex32(actors.member_secret);
  await writerKeysReady();

  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const failing = adoptWriterDeliveries(deliveries, folded, community.id, actors.general, actors.member, async () => {
    await gate;
    throw new Error("signer timed out");
  });
  const working = await adoptWriterDeliveries(deliveries, folded, community.id, actors.general, actors.member, async (pk, w) =>
    nip44Decrypt(w, getConversationKey(memberSk, pk)),
  );
  expect(working).toBe(true);
  release();
  await failing;

  expect(bytesToHex(usableWriter(folded, community.id, actors.general, actors.member)!.secret)).toBe(actors.writer_secret);
  expect(canPostIn(folded, community.id, actors.general, actors.member)).toBe(true);
});
