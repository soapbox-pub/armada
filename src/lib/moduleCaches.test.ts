/**
 * The module-cache ledger: every Map and Set declared at module scope in src/
 * lives for the whole session, and on a phone the WebView renderer is killed once
 * it grows too large, so each one is either a `BoundedMap` (src/lib/boundedMap.ts)
 * or named in scripts/memory/module-caches.json with what bounds it.
 *
 * A new one fails here: make it a BoundedMap, or add it to the ledger saying what
 * keeps it small however long the app stays open (a cap, a size budget, a fixed
 * key space, settle-and-delete) and whether logout clears it. "unreviewed" marks
 * the entries that predate the ledger, which are to be replaced as they are read.
 */
import { describe, expect, it } from "vitest";

import ledger from "../../scripts/memory/module-caches.json";
import { moduleCaches } from "../../scripts/memory/scan.mjs";

const entries = ledger as Record<string, string>;
const found = (moduleCaches as (root: string) => Array<{ id: string; kind: string; line: number }>)(process.cwd());

describe("module-cache ledger", () => {
  it("names every module-level Map and Set", () => {
    const missing = found.filter((c) => !(c.id in entries)).map((c) => `${c.id} (line ${c.line})`);
    expect(missing, "module-level Maps/Sets with no ledger entry: use BoundedMap, or add them to scripts/memory/module-caches.json with their bound").toEqual([]);
  });

  it("names nothing that is no longer there", () => {
    const ids = new Set(found.map((c) => c.id));
    expect(Object.keys(entries).filter((id) => !ids.has(id)), "ledger entries whose declaration is gone").toEqual([]);
  });

  it("says what bounds each entry", () => {
    expect(Object.entries(entries).filter(([, bound]) => !bound.trim()).map(([id]) => id)).toEqual([]);
  });
});
