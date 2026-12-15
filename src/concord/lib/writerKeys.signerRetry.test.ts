/**
 * How long a writer key blob the signer gave nothing for is passed over: an hour
 * when the user declined (asking again would prompt them), minutes when the signer
 * failed (a bunker reconnecting should unlock posting without a click).
 */
import { IDBFactory } from "fake-indexeddb";
import { decrypt as nip44Decrypt, getConversationKey } from "nostr-tools/nip44";
import type { NostrEvent } from "nostr-tools/pure";
import { afterEach, expect, it, vi } from "vitest";

import { foldControlState, openControlWraps } from "@/concord/lib/control";
import { accessPlane, parseDelivery, type ParsedDelivery } from "@/concord/lib/delivery";
import { controlGroupKey, hex32 } from "@/concord/lib/derive";
import { openWrap } from "@/concord/lib/stream";
import type { Community } from "@/concord/lib/types";
import { adoptWriterDeliveries, canPostIn, writerKeysReady } from "@/concord/lib/writerKeys";

import actors from "./fixtures/cord25/writers.actors.json";
import fixture from "./fixtures/cord25/writers.json";

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();

afterEach(() => vi.restoreAllMocks());

it("waits the hour after a decline, but only minutes after a signer failure", async () => {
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
  const working = async (pk: string, w: string) => nip44Decrypt(w, getConversationKey(memberSk, pk));
  await writerKeysReady();

  let now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const poll = (decrypt: (pk: string, w: string) => Promise<string>) =>
    adoptWriterDeliveries(deliveries, folded, community.id, actors.general, actors.member, decrypt);
  const minutes = (n: number) => { now += n * 60_000; };

  await poll(async () => { throw new DOMException("User rejected the request", "NotAllowedError"); });
  minutes(6);
  await poll(working);
  expect(canPostIn(folded, community.id, actors.general, actors.member)).toBe(false);

  minutes(55); // past the decline's hour
  await poll(async () => { throw new Error("nip44_decrypt timed out"); });
  expect(canPostIn(folded, community.id, actors.general, actors.member)).toBe(false);
  minutes(6);
  await poll(working);
  expect(canPostIn(folded, community.id, actors.general, actors.member)).toBe(true);
});
