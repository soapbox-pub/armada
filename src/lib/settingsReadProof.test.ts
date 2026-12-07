import { beforeEach, describe, expect, it } from "vitest";
import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import { NSecSigner } from "@nostrify/nostrify";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

import { getArmadaDB } from "@/lib/db/armadaDB";
import { encodeSettingsRoot } from "@/lib/settingsRoot";
import { settingsKeyring } from "@/lib/settingsKeys";
import { proveSettingsRead } from "@/lib/settingsReadProof";
import { clearSettingsRootMemory, resolveSettingsKeys } from "@/lib/settingsRootStore";

const SK = new Uint8Array(32).fill(23);
const PUBKEY = getPublicKey(SK);
const signer = new NSecSigner(SK);
const HOME = "wss://home.example";
const BUSY = "wss://busy.example";

function matches(filter: NostrFilter, event: NostrEvent): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith("#") || !Array.isArray(values)) continue;
    if (!event.tags.some(([name, value]) => name === key.slice(1) && values.includes(value!))) return false;
  }
  return true;
}

class MemoryStore {
  events: NostrEvent[] = [];
  async event(event: NostrEvent) {
    if (!this.events.some((held) => held.id === event.id)) this.events.push(event);
  }
  async query(filters: NostrFilter[]) {
    return this.events.filter((event) => filters.some((filter) => matches(filter, event)));
  }
}

let store: MemoryStore;
let wire: NostrEvent[];
let down: Set<string>;

/** A relay that keeps every edition, answering each filter with its newest few (ditto-relay). */
const RELAY_CAP = 2;
const nostr = {
  relay: (url: string) => ({
    query: async (filters: NostrFilter[]) => {
      if (down.has(url)) throw new Error("signal timed out");
      const out = new Map<string, NostrEvent>();
      for (const filter of filters) {
        wire
          .filter((event) => matches(filter, event))
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, Math.min(filter.limit ?? Infinity, RELAY_CAP))
          .forEach((event) => out.set(event.id, event));
      }
      return [...out.values()];
    },
  }),
};

async function derivedDoc(doc: { pubkey: string; d: string; signer: NSecSigner }, content: unknown, createdAt: number) {
  return doc.signer.signEvent({
    kind: 30078,
    content: await doc.signer.nip44.encrypt(doc.pubkey, JSON.stringify(content)),
    tags: [["d", doc.d]],
    created_at: createdAt,
  });
}

async function rootEvent(root: string): Promise<NostrEvent> {
  return finalizeEvent({
    kind: 30078,
    content: await signer.nip44.encrypt(PUBKEY, encodeSettingsRoot({ v: 1, root })),
    tags: [["d", "armada"]],
    created_at: 100,
  }, SK);
}

const prove = (keyring: Parameters<typeof proveSettingsRead>[4] = null) =>
  proveSettingsRead(nostr as never, store as never, PUBKEY, [HOME, BUSY], keyring, new AbortController().signal);

beforeEach(async () => {
  clearSettingsRootMemory();
  await getArmadaDB().kv.delete(`nip78root:${PUBKEY}`);
  await getArmadaDB().kv.delete(`nip78root-prev:${PUBKEY}`);
  store = new MemoryStore();
  wire = [];
  down = new Set();
});

describe("proveSettingsRead", () => {
  it("is complete when every account relay answered and the account has no settings root", async () => {
    await expect(prove()).resolves.toBe("complete");
  });

  it("is unknown while a relay that may hold a document hasn't answered, storing what the others sent", async () => {
    const legacy = finalizeEvent({ kind: 30078, content: "x", tags: [["d", "armada/rail"]], created_at: 5 }, SK);
    wire.push(legacy);
    down.add(BUSY);
    await expect(prove()).resolves.toBe("unknown");
    expect(store.events.map((event) => event.id)).toEqual([legacy.id]);
  });

  it("is unknown while a root is on disk this device hasn't opened: its documents weren't read", async () => {
    wire.push(await rootEvent("cc".repeat(32)));
    await expect(prove()).resolves.toBe("unknown");
  });

  it("is complete once the device holds the newest root and has read the documents under it", async () => {
    const root = "dd".repeat(32);
    const keyring = settingsKeyring(root);
    const rail = await derivedDoc(keyring.settings.rail as never, { railLayout: [] }, 200);
    const reads = await derivedDoc(keyring.settings["read-state-recent"] as never, { readState: { "c2:x": 5 } }, 200);
    wire.push(await rootEvent(root), rail, reads);
    await store.event(wire[0]!);
    expect((await resolveSettingsKeys(store as never, signer, PUBKEY)).keyring?.id).toBe(keyring.id);

    await expect(prove(keyring)).resolves.toBe("complete");
    // The documents under the root were asked for, and stored for the app to apply.
    expect(store.events.some((event) => event.id === rail.id)).toBe(true);
    expect(store.events.some((event) => event.id === reads.id)).toBe(true);
  });

  it("is unknown when the root was opened while a read made without its keys was out", async () => {
    // The read began before the signer opened the root, so it asked for nothing under it.
    const root = "aa".repeat(32);
    const keyring = settingsKeyring(root);
    wire.push(await rootEvent(root), await derivedDoc(keyring.settings.rail as never, { railLayout: [] }, 200));
    await store.event(wire[0]!);
    await resolveSettingsKeys(store as never, signer, PUBKEY);

    await expect(prove(null)).resolves.toBe("unknown");
    await expect(prove(keyring)).resolves.toBe("complete");
  });

  it("finds a document beside a busier one on a relay that answers each filter with its newest few", async () => {
    const root = "ee".repeat(32);
    const keyring = settingsKeyring(root);
    const rail = await derivedDoc(keyring.settings.rail as never, { railLayout: [{ type: "folder", id: "f", name: "", keys: [] }] }, 300);
    // Newer editions of another document, more than the relay returns for one filter.
    const metadata = await Promise.all([400, 401, 402, 403].map((at) => derivedDoc(keyring.settings.metadata as never, { theme: "dark" }, at)));
    wire.push(await rootEvent(root), rail, ...metadata);
    await store.event(wire[0]!);
    await resolveSettingsKeys(store as never, signer, PUBKEY);

    await expect(prove(keyring)).resolves.toBe("complete");
    expect(store.events.some((event) => event.id === rail.id)).toBe(true);
  });
});
