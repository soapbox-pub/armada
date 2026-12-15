/**
 * A writer key delivered while the signer can't decrypt: the composer is told the
 * key arrived and the signer is what holds it, and a retry from the click opens it
 * rather than waiting out the window a failed blob is skipped for.
 */
import { IDBFactory } from "fake-indexeddb";
import { decrypt as nip44Decrypt, getConversationKey } from "nostr-tools/nip44";
import type { NostrEvent } from "nostr-tools/pure";
import { expect, it } from "vitest";

import { foldControlState, openControlWraps } from "@/concord/lib/control";
import { accessPlane, parseDelivery, type ParsedDelivery } from "@/concord/lib/delivery";
import { controlGroupKey, hex32 } from "@/concord/lib/derive";
import { openWrap } from "@/concord/lib/stream";
import type { Community } from "@/concord/lib/types";
import {
  adoptWriterDeliveries,
  canPostIn,
  retryUndecryptedWriterKey,
  subscribeUndecryptedWriterKeys,
  writerKeysReady,
  writerKeyUndecrypted,
} from "@/concord/lib/writerKeys";

import actors from "./fixtures/cord25/writers.actors.json";
import fixture from "./fixtures/cord25/writers.json";

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();

it("says a delivered key is waiting on the signer, and takes it on a retry", async () => {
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
  let notified = 0;
  const unsubscribe = subscribeUndecryptedWriterKeys(() => notified++);

  expect(writerKeyUndecrypted(folded, c.id, actors.general)).toBe(false);
  // The certificate rides in the clear and is taken; the key isn't.
  await adoptWriterDeliveries(deliveries, folded, community.id, actors.general, actors.member, async () => {
    throw new Error("signer not connected");
  });
  expect(canPostIn(folded, community.id, actors.general, actors.member)).toBe(false);
  expect(writerKeyUndecrypted(folded, c.id, actors.general)).toBe(true);
  expect(notified).toBe(1);

  // The poll skips a blob the signer failed on, so only the retry asks again.
  expect(await adoptWriterDeliveries(deliveries, folded, community.id, actors.general, actors.member, working)).toBe(false);
  expect(writerKeyUndecrypted(folded, c.id, actors.general)).toBe(true);

  expect(await retryUndecryptedWriterKey(folded, community.id, actors.general, actors.member, working)).toBe(true);
  expect(canPostIn(folded, community.id, actors.general, actors.member)).toBe(true);
  expect(writerKeyUndecrypted(folded, c.id, actors.general)).toBe(false);
  unsubscribe();
});
