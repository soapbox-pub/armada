/**
 * Collecting writer deliveries on a launch, before the held keys have loaded from the
 * store: what was stored must survive, however the collection goes.
 */
import { IDBFactory } from "fake-indexeddb";
import type { NostrEvent } from "nostr-tools/pure";
import { describe, expect, it } from "vitest";

import { foldControlState, openControlWraps } from "@/concord/lib/control";
import { accessPlane, parseDelivery, type ParsedDelivery } from "@/concord/lib/delivery";
import { controlGroupKey, hex32 } from "@/concord/lib/derive";
import { openWrap } from "@/concord/lib/stream";
import { getArmadaDB } from "@/lib/db/armadaDB";

import actors from "./fixtures/cord25/writers.actors.json";
import fixture from "./fixtures/cord25/writers.json";

(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();

describe("collecting writer keys before the store has loaded", () => {
  it("keeps the stored key when a delivery's key can't be opened yet", async () => {
    const c = fixture.community;
    const communityId = hex32(c.id);
    const events = fixture.events as unknown as NostrEvent[];
    const read = controlGroupKey(hex32(c.root), communityId, BigInt(c.root_epoch));
    const folded = foldControlState(openControlWraps(events, [{ pk: c.control_pk!, get convKey() { return read.convKey; }, restricted: true }]), communityId, c.owner);
    const plane = accessPlane({ id: communityId, idHex: c.id, root: hex32(c.root), rootEpoch: BigInt(c.root_epoch) } as never, hex32(actors.general));
    const deliveries = events
      .filter((e) => e.pubkey === plane.pk)
      .map((e) => parseDelivery(openWrap(e, plane)))
      .filter((d): d is ParsedDelivery => d !== undefined);
    // What an earlier run of the app collected.
    await getArmadaDB().kv.set(`c2writer:${c.id}:${actors.general}:${actors.writer_epoch}`, { secret: actors.writer_secret, cert: actors.writer_cert });

    const { adoptWriterDeliveries, canPostIn } = await import("@/concord/lib/writerKeys");
    // A signer still busy with the backlog: the key's blob won't open this pass.
    const busy = async () => Promise.reject(new Error("signer timed out"));
    await adoptWriterDeliveries(deliveries, folded, communityId, actors.general, actors.member, busy);

    expect(canPostIn(folded, communityId, actors.general, actors.member)).toBe(true);
    expect(await getArmadaDB().kv.get(`c2writer:${c.id}:${actors.general}:${actors.writer_epoch}`)).toEqual(
      expect.objectContaining({ secret: actors.writer_secret }),
    );
  });
});
