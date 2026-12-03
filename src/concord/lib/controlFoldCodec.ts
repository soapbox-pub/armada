import type { EntityHead, FoldedControl } from "@/concord/lib/control";
import { bytesToHex } from "@/concord/lib/derive";
import { parseEdition, type ParsedEdition } from "@/concord/lib/edition";
import type { OpenedEvent } from "@/concord/lib/stream";

/**
 * The stored form of a control fold. Every head edition is `parseEdition` of the
 * rumor it arrived in, so only that rumor is stored and a read parses it again;
 * a head that is its edition's own is stored as a mark. Written whole, a head
 * carried its rumor beside every field derived from it (and from a sweep, its seal:
 * the rumor once more), which made a 600-member community's snapshot 1.5 MB, read
 * whole at every boot. The seal is kept in KV (`readStoredSeal`, which compaction
 * already falls back to).
 */
const FORM = 2;
/** A head that is its edition's own (`headOf`). */
const OWN_HEAD = 0;

type StoredEdition = { o: OpenedEvent } | ParsedEdition;
type StoredFold = Omit<FoldedControl, "headEditions" | "heads"> & {
  headEditions: Map<string, StoredEdition>;
  heads: Map<string, EntityHead | typeof OWN_HEAD>;
  storedHeads?: number;
};

const eqBytes = (a: Uint8Array | undefined, b: Uint8Array | undefined) => {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

function sameEdition(a: ParsedEdition, b: ParsedEdition): boolean {
  return a.author === b.author && a.vsk === b.vsk && a.version === b.version && a.content === b.content
    && a.createdAt === b.createdAt && eqBytes(a.entityId, b.entityId) && eqBytes(a.selfHash, b.selfHash)
    && eqBytes(a.rumorId, b.rumorId) && eqBytes(a.prevHash, b.prevHash) && eqBytes(a.binding, b.binding)
    && (a.authority === undefined) === (b.authority === undefined)
    && (a.authority === undefined || (a.authority.version === b.authority!.version
      && eqBytes(a.authority.entityId, b.authority!.entityId) && eqBytes(a.authority.editionHash, b.authority!.editionHash)));
}

/** Without what the store keeps elsewhere: the seal, and the wrap it came in. */
function rumorOf(opened: OpenedEvent): OpenedEvent {
  const { seal: _seal, wrapId: _wrapId, streamPk: _streamPk, ...rest } = opened;
  return rest;
}

/** Each edition's stored form, once: heads outlive many folds. */
const storedForms = new WeakMap<ParsedEdition, StoredEdition>();

function storedEdition(edition: ParsedEdition): StoredEdition {
  let stored = storedForms.get(edition);
  if (stored) return stored;
  const o = rumorOf(edition.opened);
  try {
    // Only where a read gets the same edition back.
    stored = sameEdition(parseEdition(o), edition) ? { o } : { ...edition, opened: o };
  } catch {
    stored = { ...edition, opened: o };
  }
  storedForms.set(edition, stored);
  return stored;
}

const ownHead = (h: EntityHead, e: ParsedEdition | undefined) =>
  e !== undefined && !h.rebased && h.version === e.version && eqBytes(h.hash, e.selfHash)
  && h.rumorId === bytesToHex(e.rumorId) && h.author === e.author && h.vsk === e.vsk;

function headOf(p: ParsedEdition): EntityHead {
  return { version: p.version, hash: p.selfHash, rumorId: bytesToHex(p.rumorId), author: p.author, vsk: p.vsk };
}

export const controlFoldCodec = {
  toStored(value: unknown): unknown {
    const fold = value as FoldedControl;
    if (!(fold?.headEditions instanceof Map) || !(fold.heads instanceof Map)) return value;
    const headEditions = new Map<string, StoredEdition>();
    for (const [eid, edition] of fold.headEditions) headEditions.set(eid, storedEdition(edition));
    const heads = new Map<string, EntityHead | typeof OWN_HEAD>();
    for (const [eid, head] of fold.heads) heads.set(eid, ownHead(head, fold.headEditions.get(eid)) ? OWN_HEAD : head);
    return { ...fold, headEditions, heads, storedHeads: FORM } satisfies StoredFold;
  },
  /** Whether a stored snapshot predates this form, and is worth writing again in it. */
  outdated(value: unknown): boolean {
    const stored = value as StoredFold;
    return stored?.headEditions instanceof Map && stored.storedHeads !== FORM;
  },
  fromStored(value: unknown): unknown {
    const stored = value as StoredFold;
    if (!(stored?.headEditions instanceof Map) || !(stored.heads instanceof Map)) return value;
    if (stored.storedHeads !== FORM) return value;
    delete stored.storedHeads;
    const headEditions = new Map<string, ParsedEdition>();
    for (const [eid, s] of stored.headEditions) {
      // An edition a read couldn't reproduce was stored whole.
      headEditions.set(eid, "o" in s ? parseEdition(s.o) : s);
    }
    const heads = new Map<string, EntityHead>();
    for (const [eid, h] of stored.heads) {
      if (h !== OWN_HEAD) heads.set(eid, h);
      else {
        const e = headEditions.get(eid);
        if (e) heads.set(eid, headOf(e));
      }
    }
    return { ...stored, headEditions, heads } as FoldedControl;
  },
};
