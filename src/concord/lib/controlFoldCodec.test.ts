import { describe, expect, it } from "vitest";

import { foldControlState, isCurrentFoldedControl, type FoldedControl } from "@/concord/lib/control";
import { controlFoldCodec } from "@/concord/lib/controlFoldCodec";
import { Permissions } from "@/concord/lib/roles";
import { decode, encode, encodeFold } from "@/lib/foldedCache";
import { KIND_SEAL_PLAINTEXT } from "@/concord/lib/kinds";
import { bytesToHex } from "@/concord/lib/derive";
import { buildEditionRumor, parseEdition, type ParsedEdition } from "@/concord/lib/edition";
import { storedToOpened } from "@/concord/lib/rumorStore";
import { rankedCommunity } from "@/test/concordEditions";

/**
 * A fold whose head editions arrived from a sweep: each is parsed from a real rumor,
 * and its opened event still carries its seal and envelope.
 */
function sweptFold(): FoldedControl {
  const { c, base } = rankedCommunity(Permissions.MANAGE_CHANNELS);
  const fold = foldControlState(base, c.id, c.owner);
  const headEditions = new Map<string, ParsedEdition>();
  const heads = new Map(fold.heads);
  for (const [eid, e] of fold.headEditions) {
    const rumor = buildEditionRumor({ vsk: e.vsk, entityId: e.entityId, version: e.version, prevHash: e.prevHash, content: e.content, actorPubkey: e.author, createdAtSecs: e.createdAt, authority: e.authority, binding: e.binding });
    const opened = {
      ...storedToOpened(rumor),
      wrapId: "aa".repeat(32),
      streamPk: "bb".repeat(32),
      sealKind: KIND_SEAL_PLAINTEXT,
      seal: { id: "cc".repeat(32), pubkey: e.author, kind: KIND_SEAL_PLAINTEXT, created_at: e.createdAt, tags: [], content: JSON.stringify(rumor), sig: "dd".repeat(64) },
    };
    const parsed = parseEdition(opened);
    headEditions.set(eid, parsed);
    heads.set(eid, { version: parsed.version, hash: parsed.selfHash, rumorId: bytesToHex(parsed.rumorId), author: parsed.author, vsk: parsed.vsk });
  }
  return { ...fold, headEditions, heads };
}

/** What a read gives back: the fold, the envelope gone. */
function withoutEnvelope(fold: FoldedControl): FoldedControl {
  const headEditions = new Map([...fold.headEditions].map(([eid, e]) => {
    const { seal: _s, wrapId: _w, streamPk: _p, ...opened } = e.opened;
    return [eid, { ...e, opened }];
  }));
  return { ...fold, headEditions };
}

describe("controlFoldCodec", () => {
  it("restores every field a fold's readers use, without the seal and envelope", () => {
    const fold = sweptFold();
    const read = controlFoldCodec.fromStored(decode(encodeFold("concord2-fold:x", fold))) as FoldedControl;
    expect(isCurrentFoldedControl(read)).toBe(true);
    // As the generic encoding read it back (which drops undefined fields), less the envelope.
    expect(read).toEqual(decode(encode(withoutEnvelope(fold))));
    expect(read).not.toHaveProperty("storedHeads");
  });

  it("stores each head's content once", () => {
    const fold = sweptFold();
    const generic = encode(fold).length;
    const stored = encodeFold("concord2-fold:x", fold).length;
    expect(stored).toBeLessThan(generic * 0.75);
    for (const edition of fold.headEditions.values()) {
      expect(encodeFold("concord2-fold:x", fold).split(JSON.stringify(edition.content).slice(1, -1)).length - 1).toBe(1);
    }
  });

  it("reads a snapshot written before it unchanged", () => {
    const fold = sweptFold();
    const read = controlFoldCodec.fromStored(decode(encode(fold))) as FoldedControl;
    expect(read).toEqual(decode(encode(fold)));
  });

  it("keeps whole an edition its rumor doesn't parse back to", () => {
    const fold = sweptFold();
    const [first] = fold.headEditions.values();
    first.opened.content = "different";
    const read = controlFoldCodec.fromStored(decode(encodeFold("concord2-fold:x", fold))) as FoldedControl;
    expect([...read.headEditions.values()][0].opened.content).toBe("different");
  });

  it("tells an old snapshot from one in this form", () => {
    const fold = sweptFold();
    expect(controlFoldCodec.outdated(decode(encode(fold)))).toBe(true);
    expect(controlFoldCodec.outdated(decode(encodeFold("concord2-fold:x", fold)))).toBe(false);
  });

  it("stores a head as its rumor and its own head as a mark", () => {
    const fold = sweptFold();
    const stored = controlFoldCodec.toStored(fold) as { headEditions: Map<string, object>; heads: Map<string, unknown> };
    for (const e of stored.headEditions.values()) expect(Object.keys(e)).toEqual(["o"]);
    expect([...stored.heads.values()].filter((h) => h === 0).length).toBe(fold.headEditions.size);
  });

  it("keeps a rebased head whole", () => {
    const fold = sweptFold();
    const [eid, head] = [...fold.heads][0];
    fold.heads.set(eid, { ...head, rebased: true });
    const read = controlFoldCodec.fromStored(decode(encodeFold("concord2-fold:x", fold))) as FoldedControl;
    expect(read.heads.get(eid)).toEqual({ ...head, rebased: true });
  });

});
