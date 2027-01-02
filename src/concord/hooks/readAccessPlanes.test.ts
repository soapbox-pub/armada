import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import type { NostrFilter } from "@nostrify/nostrify";
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate, type NostrEvent } from "nostr-tools/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const opens = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/concord/lib/stream", async (orig) => {
  const real = await orig<typeof import("@/concord/lib/stream")>();
  return {
    ...real,
    openWrapsBatched: (...args: Parameters<typeof real.openWrapsBatched>) => ((opens.count += args[0].length), real.openWrapsBatched(...args)),
  };
});

import { _configureOpeningsBudgetForTests, _configurePartialSlotHoldForTests, clearAccessPlaneMemory, historySentBy, MEMBER_WALK_REACH, PLANE_READS_MAX_WRAPS, planeReadsHeld, readAccessPlanes, type PlaneOpened } from "@/concord/hooks/useChannelAccess";
import { accessPlane, parseDelivery } from "@/concord/lib/delivery";
import { buildHistoryRumor, historyLocator, parseHistoryDelivery } from "@/concord/lib/history";
import { myLocator } from "@/concord/lib/rekey";
import { KIND_SEAL_ENCRYPTED } from "@/concord/lib/kinds";
import { buildRumor, sealRumor, wrapSeal } from "@/concord/lib/stream";
import type { Community } from "@/concord/lib/types";
import { getArmadaDB } from "@/lib/db/armadaDB";
import { negentropyRelay } from "@/test/negentropyRelay";
import { nip77 } from "nostr-tools";

const root = randomBytes(32);
const channel = bytesToHex(randomBytes(32));
const community = {
  id: randomBytes(32),
  idHex: "c0",
  owner: "00".repeat(32),
  root,
  rootEpoch: 0n,
  heldRoots: [{ epoch: 0n, key: root }],
  privateChannels: [],
  relays: ["wss://a.test", "wss://b.test", "wss://c.test"],
} as unknown as Community;
const plane = accessPlane(community, Buffer.from(channel, "hex"));
const sk = generateSecretKey();
const signer = { signEvent: async (t: EventTemplate) => finalizeEvent(t, sk) };

/** `n` distinct-id copies of one real plane wrap, dated `at`. */
async function wraps(n: number, at: number, on = plane): Promise<NostrEvent[]> {
  const rumor = buildRumor({ kind: 3303, content: "x", tags: [], pubkey: getPublicKey(sk), createdAtSecs: at });
  const wrap = await wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, on, signer), on);
  return Array.from({ length: n }, () => ({ ...wrap, id: bytesToHex(randomBytes(32)), created_at: at }));
}

/** `n` real, distinct plane wraps (each id its hash), dated `at` (or `at(i)`). */
async function realWraps(n: number, at: number | ((i: number) => number), on = plane): Promise<NostrEvent[]> {
  return Promise.all(Array.from({ length: n }, async (_, i) => {
    const createdAtSecs = typeof at === "number" ? at : at(i);
    const rumor = buildRumor({ kind: 3303, content: `x${i}`, tags: [], pubkey: getPublicKey(sk), createdAtSecs });
    return wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, on, signer), on, { createdAt: createdAtSecs });
  }));
}

/** `n` real deliveries on the plane at epoch 1, each with a blob for `a` and one for `b`. */
async function deliveries(n: number, at: number, a: string, b: string): Promise<NostrEvent[]> {
  const author = getPublicKey(sk);
  return Promise.all(Array.from({ length: n }, async (_, i) => {
    const blobs = [{ locator: myLocator(author, a, channel, 1n), wrapped: `A${i}` }, { locator: myLocator(author, b, channel, 1n), wrapped: `B${i}` }];
    const rumor = buildRumor({ kind: 3303, content: JSON.stringify(blobs), tags: [["scope", channel], ["newepoch", "1"], ["delivery", "access"]], pubkey: author, createdAtSecs: at });
    return wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, plane, signer), plane, { createdAt: at });
  }));
}

/** `n` wraps on the plane that open as nothing, as anyone holding the root can post, each id its hash. */
function junk(n: number, at: (i: number) => number, on = plane): NostrEvent[] {
  return Array.from({ length: n }, (_, i) =>
    finalizeEvent({ kind: 1059, content: Buffer.from(randomBytes(96)).toString("base64"), tags: [["p", bytesToHex(randomBytes(32))]], created_at: at(i) }, on.sk));
}

/** A relay answering like strfry: newest first, ties by id, `limit` honored up to `cap`. */
function relayOver(events: NostrEvent[], seen: NostrFilter[], cap = Infinity) {
  return {
    query: async ([f]: NostrFilter[]) => {
      seen.push(f);
      return events
        .filter((e) => (!f.ids || f.ids.includes(e.id)) && (!f.authors || f.authors.includes(e.pubkey)) && (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until))
        .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
        .slice(0, Math.min(f.limit ?? Infinity, cap));
    },
  };
}

const signal = new AbortController().signal;

/** Every stored plane read and opening, gone: a fresh install. */
async function wipeStore(): Promise<void> {
  const kv = getArmadaDB().kv;
  for (const prefix of ["c2pw:", "c2pr:", "c2pt:"]) await Promise.all((await kv.list({ prefix })).map(({ key }) => kv.delete(key)));
}

/** The store's keys under `prefix`, once the writes a read left behind have landed. */
async function storedKeys(prefix: string): Promise<string[]> {
  return (await getArmadaDB().kv.list({ prefix })).map(({ key }) => key);
}

describe("readAccessPlanes", () => {
  beforeEach(async () => {
    clearAccessPlaneMemory();
    await wipeStore();
  });
  afterEach(() => vi.restoreAllMocks());

  it("reads past a same-second wall wider than a page", async () => {
    const plane = [...(await wraps(450, 1_000)), ...(await wraps(3, 900))];
    const filters: NostrFilter[] = [];
    const nostr = { relay: () => relayOver(plane, filters) };
    const got = await readAccessPlanes(nostr as never, community, [channel], signal);
    expect(new Set(got.map((g) => g.opened.wrapId)).size).toBe(453);
  });

  it("pages each plane on its own, so one plane's flood can't hide another's deliveries", async () => {
    const other = bytesToHex(randomBytes(32));
    const otherPlane = accessPlane(community, Buffer.from(other, "hex"));
    const events = [...(await wraps(1_300, 2_000)).map((w, i) => ({ ...w, created_at: 2_000 + i })), ...(await wraps(1, 1_000, otherPlane))];
    const nostr = { relay: () => relayOver(events, []) };
    const got = await readAccessPlanes(nostr as never, community, [channel, other], signal);
    expect(got.filter((g) => g.channelIdHex === other)).toHaveLength(1);
  });

  it("holds each delivery with only the reader's own ciphertext, and serves it to no other account", async () => {
    const me = "aa".repeat(32);
    const other = "cc".repeat(32);
    const blobOf = (d: NonNullable<ReturnType<typeof parseDelivery>>, who: string) => d.blobs.find((b) => b.locator === myLocator(d.deliverer, who, channel, 1n))?.wrapped;
    const plane = await deliveries(3, Math.floor(Date.now() / 1000) - 600, me, other);
    const nostr = { relay: () => relayOver(plane, []) };
    const mine = await readAccessPlanes(nostr as never, community, [channel], signal, { me });
    expect(mine).toHaveLength(3);
    for (const { opened } of mine) {
      const d = parseDelivery(opened)!;
      expect(blobOf(d, me)).toMatch(/^A/);
      // The other member is still seen as served: their locator stays, without its ciphertext.
      expect(blobOf(d, other)).toBe("");
    }
    opens.count = 0;
    expect(await readAccessPlanes(nostr as never, community, [channel], signal, { me })).toHaveLength(3);
    expect(opens.count).toBe(0);
    // Held for `me`, so another account's read opens them again, for it.
    const theirs = await readAccessPlanes(nostr as never, community, [channel], signal, { me: other });
    expect(opens.count).toBe(3);
    for (const { opened } of theirs) expect(blobOf(parseDelivery(opened)!, other)).toMatch(/^B/);
  });

  it("reopens only the wraps a re-read adds", async () => {
    const now = Math.floor(Date.now() / 1000);
    const plane = await realWraps(5, now - 600);
    const nostr = { relay: () => relayOver(plane, []) };
    await readAccessPlanes(nostr as never, community, [channel], signal);
    opens.count = 0;
    plane.push(...(await realWraps(1, now)));
    expect(await readAccessPlanes(nostr as never, community, [channel], signal)).toHaveLength(6);
    expect(opens.count).toBe(1);
  });

  describe("a sender's past epochs sent again and again", () => {
    const sender = getPublicKey(sk);
    const [me, other, third] = ["aa", "cc", "dd"].map((b) => b.repeat(32));
    const at = Math.floor(Date.now() / 1000) - 7_200;
    const history = async (to: string, epoch: bigint, i: number): Promise<NostrEvent> => {
      const rumor = buildHistoryRumor(sender, channel, epoch, [{ locator: historyLocator(sender, to, channel, epoch), wrapped: `W${i}` }], at + i);
      return wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, plane, signer), plane, { createdAt: at + i });
    };

    it("holds one copy of each to others and every one to the reader, and goes on from the store", async () => {
      const events = await Promise.all([0, 1, 2, 3, 4].flatMap((i) => [history(other, 1n, i), history(other, 2n, i), history(me, 1n, i)]));
      let served = 0;
      const nostr = { relay: () => ({ query: async (f: NostrFilter[]) => {
        const got = await relayOver(events, []).query(f);
        served += got.length;
        return got;
      } }) };
      const check = (got: PlaneOpened[]) => {
        const parsed = got.map((g) => parseHistoryDelivery(g.opened, channel)!);
        const to = (who: string) => parsed.filter((d) => d.blobs[0].locator === historyLocator(sender, who, channel, d.epoch));
        expect(to(other).map((d) => Number(d.epoch)).sort()).toEqual([1, 2]);
        expect(to(me)).toHaveLength(5);
      };
      await readAccessPlanes(nostr as never, community, [channel], signal, { me });
      check(await readAccessPlanes(nostr as never, community, [channel], signal, { me }));
      await vi.waitFor(async () => expect(await storedKeys("c2pw:")).toHaveLength(15));
      // A relaunch: every wrap is still known, so nothing is fetched or opened again.
      clearAccessPlaneMemory();
      served = 0;
      opens.count = 0;
      check(await readAccessPlanes(nostr as never, community, [channel], signal, { me }));
      expect({ opened: opens.count, served }).toEqual({ opened: 0, served: 0 });
    });

    it("are known as sent after a relaunch, from this account only", async () => {
      const events = await Promise.all([history(other, 1n, 0), history(other, 1n, 1)]);
      const nostr = { relay: () => relayOver(events, []) };
      await readAccessPlanes(nostr as never, community, [channel], signal, { me: sender });
      await vi.waitFor(async () => expect(await storedKeys("c2pr:")).not.toHaveLength(0));
      clearAccessPlaneMemory();
      const sent = await historySentBy(community, channel, sender);
      expect([sent(1n, other), sent(2n, other), sent(1n, third)]).toEqual([true, false, false]);
      await readAccessPlanes(nostr as never, community, [channel], signal, { me });
      expect((await historySentBy(community, channel, me))(1n, other)).toBe(false);
    });
  });

  it("says how far down a read the page cap cut short goes, whatever a relay holding little of it answers", async () => {
    const base = Math.floor(Date.now() / 1000) - 10_000;
    const all = (await wraps(1_500, base)).map((w, i) => ({ ...w, created_at: base + i }));
    const nostr = { relay: (url: string) => relayOver(url === "wss://a.test" ? all.slice(0, 5) : all, []) };
    const got = await readAccessPlanes(nostr as never, community, [channel], signal);
    const floor = got[0].floor!;
    // Six pages of 200, sharing a wrap at each boundary.
    expect(floor).toBeGreaterThan(base + 290);
    expect(floor).toBeLessThan(base + 320);
    clearAccessPlaneMemory();
    const few = { relay: () => relayOver(all.slice(0, 300), []) };
    expect((await readAccessPlanes(few as never, community, [channel], signal))[0].floor).toBeUndefined();
  });

  it("past its memory budget drops whole planes and loads them from the store, not the relays", async () => {
    const me = "aa".repeat(32);
    const now = Math.floor(Date.now() / 1000);
    const ids = Array.from({ length: 4 }, () => bytesToHex(randomBytes(32)));
    const events = (await Promise.all(ids.map((id) => realWraps(40, now - 7_200, accessPlane(community, Buffer.from(id, "hex")))))).flat();
    let served = 0;
    const nostr = {
      relay: () => ({
        query: async (f: NostrFilter[]) => {
          const got = await relayOver(events, []).query(f);
          served += got.length;
          return got;
        },
      }),
    };
    // Room for about two of the four planes.
    _configureOpeningsBudgetForTests(40_000);
    try {
      for (const id of ids) expect(await readAccessPlanes(nostr as never, community, [id], signal, { me })).toHaveLength(40);
      await vi.waitFor(async () => expect(await storedKeys("c2pw:")).toHaveLength(160));
      const set = vi.spyOn(getArmadaDB().kv, "set");
      served = 0;
      opens.count = 0;
      for (let round = 0; round < 3; round++) {
        for (const id of ids) expect(await readAccessPlanes(nostr as never, community, [id], signal, { me })).toHaveLength(40);
      }
      expect({ served, opened: opens.count, written: set.mock.calls.filter(([key]) => key.startsWith("c2pw:")).length }).toEqual({ served: 0, opened: 0, written: 0 });
      // A delivery made since still arrives.
      events.push(...(await realWraps(1, now, accessPlane(community, Buffer.from(ids[0], "hex")))));
      expect(await readAccessPlanes(nostr as never, community, [ids[0]], signal, { me })).toHaveLength(41);
      // Planes read together are held together, however far past the budget.
      expect(await readAccessPlanes(nostr as never, community, ids, signal, { me })).toHaveLength(161);
    } finally {
      _configureOpeningsBudgetForTests();
    }
  });

  it("doesn't reopen a wrap a relay serves as a fresh copy", async () => {
    const plane = await realWraps(4, Math.floor(Date.now() / 1000) - 600);
    // Every read a new object per wrap, as each relay and each full read hands over.
    const nostr = { relay: () => relayOver(plane.map((w) => ({ ...w, tags: w.tags.map((t) => [...t]) })), []) };
    await readAccessPlanes(nostr as never, community, [channel], signal);
    opens.count = 0;
    // Past the full-read interval: the planes are read whole again, into new objects.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 3_600_000);
    expect(await readAccessPlanes(nostr as never, community, [channel], signal)).toHaveLength(4);
    expect(opens.count).toBe(0);
  });

  it("keeps only the id of a wrap whose opening is memoized, and none of its ciphertext", async () => {
    const now = Math.floor(Date.now() / 1000);
    const plane = await realWraps(4, now - 600);
    const nostr = { relay: () => relayOver(plane, []) };
    await readAccessPlanes(nostr as never, community, [channel], signal);
    expect(planeReadsHeld()).toEqual({ planes: 3, wraps: 12, whole: 0 });
    // A re-read answers in full from the slimmed entries.
    opens.count = 0;
    expect(await readAccessPlanes(nostr as never, community, [channel], signal)).toHaveLength(4);
    expect(opens.count).toBe(0);
  });

  it("still opens a copy whose id isn't its hash", async () => {
    const plane = await realWraps(1, Math.floor(Date.now() / 1000) - 600);
    const forged = { ...plane[0], content: plane[0].content.slice(0, -4) + "AAAA" };
    let serve = plane;
    const nostr = { relay: () => relayOver(serve, []) };
    await readAccessPlanes(nostr as never, community, [channel], signal);
    opens.count = 0;
    // Past the full-read interval: the planes are read whole again, into new objects.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 3_600_000);
    serve = [forged];
    await readAccessPlanes(nostr as never, community, [channel], signal);
    expect(opens.count).toBe(1);
  });

  it("holds no more wraps than its budget, and still answers with the whole planes", async () => {
    const other = bytesToHex(randomBytes(32));
    const otherPlane = accessPlane(community, Buffer.from(other, "hex"));
    const spread = (ws: NostrEvent[]) => ws.map((w, i) => ({ ...w, created_at: 1_000 + (i % 1_500) }));
    const events = [...spread(await wraps(2_000, 1_000)), ...spread(await wraps(2_000, 1_000, otherPlane))];
    const nostr = { relay: () => relayOver(events, []) };
    // One relay's copies stay under the budget, so it reads what an unbounded cache would.
    const alone = await readAccessPlanes(nostr as never, { ...community, relays: ["wss://a.test"] } as Community, [channel, other], signal);
    expect(planeReadsHeld().wraps).toBe(alone.length);
    clearAccessPlaneMemory();
    // Three relays' copies of both don't fit.
    const got = await readAccessPlanes(nostr as never, community, [channel, other], signal);
    expect(3 * alone.length).toBeGreaterThan(PLANE_READS_MAX_WRAPS);
    expect(new Set(got.map((g) => g.opened.wrapId)).size).toBe(alone.length);
    expect(planeReadsHeld().wraps).toBeLessThanOrEqual(PLANE_READS_MAX_WRAPS);
  });

  it("keeps reading only what is new on a community past the whole-wrap budget", async () => {
    const other = bytesToHex(randomBytes(32));
    const otherPlane = accessPlane(community, Buffer.from(other, "hex"));
    const now = Math.floor(Date.now() / 1000);
    const at = (i: number) => now - 86_400 + i;
    const events = [...(await realWraps(750, at)), ...(await realWraps(750, at, otherPlane))];
    const filters: NostrFilter[] = [];
    const nostr = { relay: () => relayOver(events, filters) };
    await readAccessPlanes(nostr as never, community, [channel, other], signal);
    // Three relays' entries of both planes: past the whole-wrap budget, held slim.
    expect(planeReadsHeld()).toEqual({ planes: 6, wraps: 4_500, whole: 0 });
    expect(4_500).toBeGreaterThan(PLANE_READS_MAX_WRAPS);

    filters.length = 0;
    opens.count = 0;
    expect(await readAccessPlanes(nostr as never, community, [channel, other], signal)).toHaveLength(1_500);
    // Every plane on every relay asked only since the last read, and nothing reopened.
    expect(filters).toHaveLength(6);
    expect(filters.every((f) => f.since !== undefined)).toBe(true);
    expect(opens.count).toBe(0);
  }, 180_000);

  it("hands a member each page's deliveries while the rest of a flooded plane is still read", async () => {
    const now = Math.floor(Date.now() / 1000);
    const at = (i: number) => now - 86_400 + i;
    // 450 wraps: three pages, the first of them answered at once, the rest held back.
    const events = await realWraps(450, at);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const filters: NostrFilter[] = [];
    const served = relayOver(events, filters);
    const nostr = { relay: () => ({ query: async (fs: NostrFilter[]) => (fs[0].until !== undefined ? held.then(() => served.query(fs)) : served.query(fs)) }) };
    const early: string[] = [];
    let settled = false;
    const read = readAccessPlanes(nostr as never, community, [channel], signal, { partial: true, onOpened: (batch) => early.push(...batch.map((b) => b.opened.wrapId ?? "")) })
      .finally(() => (settled = true));
    await vi.waitFor(() => expect(early.length).toBeGreaterThanOrEqual(200), { timeout: 20_000 });
    expect(settled).toBe(false);
    // The newest page: what a delivery just made lands on.
    expect(new Set(early)).toEqual(new Set(events.slice(-200).map((e) => e.id)));
    release();
    expect(await read).toHaveLength(450);
  }, 60_000);

  it("opens each wrap once when every relay hands its page over at once", async () => {
    const events = await realWraps(30, (i) => Math.floor(Date.now() / 1000) - 86_400 + i);
    const filters: NostrFilter[] = [];
    const served = relayOver(events, filters);
    const five = { ...community, relays: ["wss://a.test", "wss://b.test", "wss://c.test", "wss://d.test", "wss://e.test"] } as Community;
    opens.count = 0;
    const handed: string[] = [];
    const read = await readAccessPlanes({ relay: () => served } as never, five, [channel], signal, { partial: true, onOpened: (batch) => handed.push(...batch.map((b) => b.opened.wrapId ?? "")) });
    expect(read).toHaveLength(30);
    expect(opens.count).toBe(30);
    expect(new Set(handed)).toEqual(new Set(events.map((e) => e.id)));
  }, 60_000);

  it("collects past a first relay that lacks the delivery, and stops reading a plane once nothing is owed", async () => {
    const now = Math.floor(Date.now() / 1000);
    // Two days of junk on every relay; the delivery, newest, only on the second and third.
    const junk = await realWraps(400, (i) => now - 2 * 86_400 + i);
    const [delivery] = await realWraps(1, now - 60);
    const asked = new Map<string, NostrFilter[]>();
    const served = new Map<string, ReturnType<typeof relayOver>>();
    const relays = ["wss://stale.test", "wss://b.test", "wss://c.test"];
    for (const url of relays) {
      asked.set(url, []);
      served.set(url, relayOver(url === relays[0] ? junk : [...junk, delivery], asked.get(url)!));
    }
    const three = { ...community, relays } as Community;
    let owed = true;
    const read = await readAccessPlanes({ relay: (url: string) => served.get(url)! } as never, three, [channel], signal, {
      partial: true,
      onOpened: (batch) => {
        if (batch.some((b) => b.opened.wrapId === delivery.id)) owed = false;
      },
      wanted: () => owed,
    });
    expect(owed).toBe(false);
    expect(read.some((r) => r.opened.wrapId === delivery.id)).toBe(true);
    // The stale relay is asked for its first page, not walked through its flood.
    expect(asked.get(relays[0])!.length).toBeLessThanOrEqual(2);
    // A relay that handed the delivery over is asked once.
    expect(Math.min(asked.get(relays[1])!.length, asked.get(relays[2])!.length)).toBeLessThanOrEqual(1);
  }, 60_000);

  it("drops a plane's held wraps once its full read has expired", async () => {
    const other = bytesToHex(randomBytes(32));
    const otherPlane = accessPlane(community, Buffer.from(other, "hex"));
    const events = [...(await wraps(3, 1_000)), ...(await wraps(2, 1_000, otherPlane))];
    const nostr = { relay: () => relayOver(events, []) };
    await readAccessPlanes(nostr as never, community, [channel], signal);
    expect(planeReadsHeld().planes).toBe(3);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 3_600_000);
    await readAccessPlanes(nostr as never, community, [other], signal);
    // Only the plane just read, once per relay.
    expect(planeReadsHeld()).toMatchObject({ planes: 3, wraps: 6 });
  });

  it("lets a member's pages queued on silent relays give their slots up, so a relay that answers is still asked", async () => {
    _configurePartialSlotHoldForTests(100);
    try {
      const me = "aa".repeat(32);
      const channels = [channel, bytesToHex(randomBytes(32)), bytesToHex(randomBytes(32))];
      const planes = channels.map((id) => accessPlane(community, Buffer.from(id, "hex")));
      const author = getPublicKey(sk);
      const at = Math.floor(Date.now() / 1000) - 600;
      const events = await Promise.all(channels.map(async (id, i) => {
        const blobs = [{ locator: myLocator(author, me, id, 1n), wrapped: "A" }];
        const rumor = buildRumor({ kind: 3303, content: JSON.stringify(blobs), tags: [["scope", id], ["newepoch", "1"], ["delivery", "access"]], pubkey: author, createdAtSecs: at });
        return wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, planes[i], signer), planes[i], { createdAt: at });
      }));
      // The first two relays (first in rank) never answer; their six first pages fill every slot,
      // and each is let go of as a lead only once it has stalled.
      const silent = { query: () => new Promise<never>(() => undefined) };
      const nostr = { relay: (url: string) => (url === "wss://c.test" ? relayOver(events, []) : silent) };
      const got = new Set<string>();
      void readAccessPlanes(nostr as never, community, channels, signal, {
        partial: true,
        me,
        onOpened: (batch) => void batch.forEach((b) => got.add(b.channelIdHex)),
        wanted: (id) => !got.has(id),
      }).catch(() => undefined);
      await vi.waitFor(() => expect([...got].sort()).toEqual([...channels].sort()), { timeout: 25_000, interval: 50 });
    } finally {
      _configurePartialSlotHoldForTests();
    }
  }, 30_000);

  it("probes every relay, then reads a member's pages off the one relay leading, and nothing more once the key is there", async () => {
    const now = Math.floor(Date.now() / 1000);
    // The key is on the second page of every relay, as a later admission's deliveries bury it.
    const junk = await realWraps(80, (i) => now - 86_400 + i);
    const [delivery] = await realWraps(1, now - 86_400 + 50);
    const asked = new Map<string, NostrFilter[]>(community.relays.map((url) => [url, []]));
    const nostr = { relay: (url: string) => relayOver([...junk, delivery], asked.get(url)!) };
    let owed = true;
    await readAccessPlanes(nostr as never, community, [channel], signal, {
      partial: true,
      onOpened: (batch) => {
        if (batch.some((b) => b.opened.wrapId === delivery.id)) owed = false;
      },
      wanted: () => owed,
    });
    expect(owed).toBe(false);
    const counts = [...asked.values()].map((f) => f.length).sort();
    expect(counts).toEqual([1, 1, 3]);
  });

  it("leads with the relay whose probe holds the newest, not the first to answer", async () => {
    const now = Math.floor(Date.now() / 1000);
    // The first relay missed the latest deliveries: its newest are a day older.
    const old = await realWraps(80, (i) => now - 2 * 86_400 + i);
    const fresh = await realWraps(30, (i) => now - 3_600 + i);
    const [delivery] = await realWraps(1, now - 3_600 + 10);
    const asked = new Map<string, NostrFilter[]>(community.relays.map((url) => [url, []]));
    const served = (url: string) => (url === community.relays[0] ? old : [...old, ...fresh, delivery]);
    const nostr = { relay: (url: string) => relayOver(served(url), asked.get(url)!) };
    let owed = true;
    await readAccessPlanes(nostr as never, community, [channel], signal, {
      partial: true,
      onOpened: (batch) => {
        if (batch.some((b) => b.opened.wrapId === delivery.id)) owed = false;
      },
      wanted: () => owed,
    });
    expect(owed).toBe(false);
    expect(asked.get(community.relays[0])).toHaveLength(1);
  });

  it("starts the next relay on a plane once the one reading it has stalled, and only that one", async () => {
    const now = Math.floor(Date.now() / 1000);
    const [delivery] = await realWraps(1, now - 600);
    const newer = await realWraps(10, (i) => now - 60 + i);
    const asked = new Map<string, NostrFilter[]>(community.relays.map((url) => [url, []]));
    // Every relay answers its probe; the first to ask past it never answers.
    let lead: string | undefined;
    const nostr = {
      relay: (url: string) => ({
        query: (filters: NostrFilter[]) => {
          if (filters[0].until !== undefined) lead ??= url;
          return url === lead ? (asked.get(url)!.push(filters[0]), new Promise<never>(() => undefined)) : relayOver([delivery, ...newer], asked.get(url)!).query(filters);
        },
      }),
    };
    let owed = true;
    const started = Date.now();
    void readAccessPlanes(nostr as never, community, [channel], signal, {
      partial: true,
      onOpened: (batch) => {
        if (batch.some((b) => b.opened.wrapId === delivery.id)) owed = false;
      },
      wanted: () => owed,
    }).catch(() => undefined);
    await vi.waitFor(() => expect(owed).toBe(false), { timeout: 15_000, interval: 50 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(5_500);
    expect([...asked.values()].filter((f) => f.some((x) => x.until !== undefined))).toHaveLength(2);
  }, 20_000);

  it("starts no other relay on a plane while the one reading it streams its page, however slowly", async () => {
    const now = Math.floor(Date.now() / 1000);
    const [delivery] = await realWraps(1, now - 60);
    const asked = new Map<string, NostrFilter[]>(community.relays.map((url) => [url, []]));
    // Past the probe, a page starts at once and then comes 12 s a wrap: a busy phone link.
    const newer = await realWraps(6, (i) => now - 30 + i);
    const nostr = {
      relay: (url: string) => ({
        query: () => Promise.reject(new Error("strict reads only")),
        queryStrict: async (filters: NostrFilter[], opts: { onEvent?: () => void }) => {
          const got = await relayOver([delivery, ...newer], asked.get(url)!).query(filters);
          if (filters[0].until === undefined) return got;
          for (const ms of [500, 12_000]) {
            await new Promise((r) => setTimeout(r, ms));
            opts.onEvent?.();
          }
          return got;
        },
      }),
    };
    let owed = true;
    await readAccessPlanes(nostr as never, community, [channel], signal, {
      partial: true,
      onOpened: (batch) => {
        if (batch.some((b) => b.opened.wrapId === delivery.id)) owed = false;
      },
      wanted: () => owed,
    });
    expect(owed).toBe(false);
    expect([...asked.values()].filter((f) => f.some((x) => x.until !== undefined))).toHaveLength(1);
  }, 30_000);

  it("goes on with a member's walk a cancelled read stopped short, rather than from the top", async () => {
    const me = "aa".repeat(32);
    const base = Math.floor(Date.now() / 1000) - 86_400;
    const plane = await realWraps(300, (i) => base + i);
    const firstAsked: NostrFilter[] = [];
    let wanted = true;
    // The read is cancelled after two pages, as a key landing re-keys it.
    const nostr = {
      relay: () => ({
        query: async (filters: NostrFilter[]) => {
          const got = await relayOver(plane, firstAsked).query(filters);
          if (firstAsked.length >= 2 * community.relays.length) wanted = false;
          return got;
        },
      }),
    };
    await readAccessPlanes(nostr as never, community, [channel], signal, { partial: true, me, wanted: () => wanted, onOpened: () => undefined }).catch(() => undefined);
    expect(wanted).toBe(false);

    const asked: NostrFilter[] = [];
    const got = await readAccessPlanes({ relay: () => relayOver(plane, asked) } as never, community, [channel], signal, { partial: true, me, wanted: () => true, onOpened: () => undefined });
    expect(new Set(got.map((g) => g.opened.wrapId)).size).toBe(300);
    // What arrived since, then on from the last page each relay read: never the plane's top again.
    expect(asked.filter((f) => f.since === undefined && f.until === undefined)).toEqual([]);
  }, 60_000);

  it("goes on with a cancelled member walk below a busy last hour, reading what arrived above it down to its floor first", async () => {
    const me = "aa".repeat(32);
    const now = Math.floor(Date.now() / 1000);
    // A hundred wraps inside the hour a resumed walk reads again above itself, the rest a day back.
    const plane = [...(await realWraps(200, (i) => now - 86_400 + i)), ...(await realWraps(100, (i) => now - 1_800 + i))];
    const firstAsked: NostrFilter[] = [];
    let wanted = true;
    const nostr = {
      relay: () => ({
        query: async (filters: NostrFilter[]) => {
          const got = await relayOver(plane, firstAsked).query(filters);
          if (firstAsked.length >= 2 * community.relays.length) wanted = false;
          return got;
        },
      }),
    };
    await readAccessPlanes(nostr as never, community, [channel], signal, { partial: true, me, wanted: () => wanted, onOpened: () => undefined }).catch(() => undefined);
    expect(wanted).toBe(false);

    const asked: NostrFilter[] = [];
    const got = await readAccessPlanes({ relay: () => relayOver(plane, asked) } as never, community, [channel], signal, { partial: true, me, wanted: () => true, onOpened: () => undefined });
    expect(new Set(got.map((g) => g.opened.wrapId)).size).toBe(300);
    // A full page of the last hour no longer sends the walk back to the plane's top.
    expect(asked.filter((f) => f.since === undefined && f.until === undefined)).toEqual([]);
  }, 60_000);

  it("goes on from a cancelled member walk still under way, rather than walking the same pages beside it", async () => {
    const me = "aa".repeat(32);
    const base = Math.floor(Date.now() / 1000) - 86_400;
    const plane = await realWraps(120, (i) => base + i);
    const asked: NostrFilter[] = [];
    const slow = { relay: () => ({ query: async (f: NostrFilter[]) => (await new Promise((r) => setTimeout(r, 100)), relayOver(plane, asked).query(f)) }) };
    let cancelled = false;
    const first = readAccessPlanes(slow as never, community, [channel], signal, { partial: true, me, wanted: () => !cancelled, onOpened: () => undefined }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 20));
    // A key landed: the first read is cancelled while its first pages are out, and a new one starts.
    cancelled = true;
    const got = await readAccessPlanes(slow as never, community, [channel], signal, { partial: true, me, wanted: () => true, onOpened: () => undefined });
    await first;
    expect(new Set(got.map((g) => g.opened.wrapId)).size).toBe(120);
    // Each relay's top page was asked once, by the first read.
    expect(asked.filter((f) => f.since === undefined && f.until === undefined)).toHaveLength(community.relays.length);
  }, 30_000);

  it("throws when no relay answered, rather than reading the planes as empty", async () => {
    const nostr = { relay: () => ({ query: async () => Promise.reject(new Error("CLOSED: auth-required")) }) };
    await expect(readAccessPlanes(nostr as never, community, [channel], signal)).rejects.toThrow();
  });

  it("answers from a majority of relays when another fails", async () => {
    const plane = await wraps(2, 1_000);
    const nostr = {
      relay: (url: string) => (url === "wss://c.test" ? { query: async () => Promise.reject(new Error("timeout")) } : relayOver(plane, [])),
    };
    const got = await readAccessPlanes(nostr as never, community, [channel], signal);
    expect(got).toHaveLength(2);
  });

  it("throws when only a minority answered, however quickly it answered empty", async () => {
    const nostr = {
      relay: (url: string) => (url === "wss://a.test" ? relayOver([], []) : { query: async () => Promise.reject(new Error("timeout")) }),
    };
    await expect(readAccessPlanes(nostr as never, community, [channel], signal)).rejects.toThrow(/1 of 3/);
  });

  it("hands a member what a minority of relays served, and still throws when none answered", async () => {
    const plane = await wraps(2, 1_000);
    const fails = { query: async () => Promise.reject(new Error("timeout")) };
    const minority = { relay: (url: string) => (url === "wss://a.test" ? relayOver(plane, []) : fails) };
    expect(await readAccessPlanes(minority as never, community, [channel], signal, { partial: true })).toHaveLength(2);
    clearAccessPlaneMemory();
    await expect(readAccessPlanes({ relay: () => fails } as never, community, [channel], signal, { partial: true })).rejects.toThrow(/0 of 3/);
  });

  it("reads again only what is new, and still answers with the whole plane", async () => {
    const now = Math.floor(Date.now() / 1000);
    const plane = await wraps(5, now - 86_400);
    const filters: NostrFilter[] = [];
    const nostr = { relay: () => relayOver(plane, filters) };
    expect(await readAccessPlanes(nostr as never, community, [channel], signal)).toHaveLength(5);
    filters.length = 0;
    plane.push(...(await wraps(1, now)));
    const again = await readAccessPlanes(nostr as never, community, [channel], signal);
    expect(again).toHaveLength(6);
    expect(filters.every((f) => f.since !== undefined && f.since > now - 2 * 3600)).toBe(true);
  });

  it("marks a delivery as deep once more wraps lie above it than a member's walk passes", async () => {
    const me = "aa".repeat(32);
    const other = "cc".repeat(32);
    const [buried] = await deliveries(1, 1_000, me, other);
    const [top] = await deliveries(1, 9_000, me, other);
    const plane = [buried, ...junk(MEMBER_WALK_REACH, (i) => 2_000 + i), top];
    const got = await readAccessPlanes({ relay: () => relayOver(plane, []) } as never, community, [channel], signal);
    expect(got.find((g) => g.opened.wrapId === buried.id)?.deep).toBe(true);
    expect(got.find((g) => g.opened.wrapId === top.id)?.deep).toBeUndefined();
  });

  describe("across a reload", () => {
    const me = "aa".repeat(32);
    const other = "cc".repeat(32);
    /** Each relay's asks, by url. */
    const askedBy = () => {
      const asked = new Map<string, NostrFilter[]>();
      return { asked, relay: (events: NostrEvent[]) => (url: string) => relayOver(events, asked.get(url) ?? (asked.set(url, []), asked.get(url)!)) };
    };

    it("reads only what arrived since, opens nothing again, and still answers with every delivery", async () => {
      const now = Math.floor(Date.now() / 1000);
      const plane = await deliveries(3, now - 600, me, other);
      const first = askedBy();
      expect(await readAccessPlanes({ relay: first.relay(plane) } as never, community, [channel], signal, { me })).toHaveLength(3);
      expect((await storedKeys(`c2pr:${me}:`)).length).toBe(3);
      expect((await storedKeys(`c2pw:${me}:`)).length).toBe(3);

      clearAccessPlaneMemory();
      opens.count = 0;
      plane.push(...(await deliveries(1, now, me, other)));
      const again = askedBy();
      const got = await readAccessPlanes({ relay: again.relay(plane) } as never, community, [channel], signal, { me });
      expect(got).toHaveLength(4);
      expect(opens.count).toBe(1);
      for (const asks of again.asked.values()) expect(asks.every((f) => f.since !== undefined && f.since > now - 2 * 3600)).toBe(true);
      // The stored openings are this account's: its own ciphertext, every other member still seen as served.
      for (const { opened } of got) {
        const d = parseDelivery(opened)!;
        expect(d.blobs.find((b) => b.locator === myLocator(d.deliverer, me, channel, 1n))?.wrapped).toMatch(/^A/);
        expect(d.blobs.find((b) => b.locator === myLocator(d.deliverer, other, channel, 1n))?.wrapped).toBe("");
      }
    });

    it("stores only the times of a read that found nothing new, and goes on from them after a launch", async () => {
      const start = Date.now();
      const plane = await deliveries(3, Math.floor(start / 1000) - 7_200, me, other);
      const nostr = { relay: askedBy().relay(plane) } as never;
      await readAccessPlanes(nostr, community, [channel], signal, { me });
      await storedKeys(`c2pr:${me}:`);
      const set = vi.spyOn(getArmadaDB().kv, "set");
      vi.spyOn(Date, "now").mockReturnValue(start + 2 * 3_600_000);
      await readAccessPlanes(nostr, community, [channel], signal, { me });
      const keys = set.mock.calls.map(([key]) => key.slice(0, 5));
      expect([keys.filter((k) => k === "c2pr:").length, keys.filter((k) => k === "c2pt:").length]).toEqual([0, 3]);
      await storedKeys("c2pt:");

      clearAccessPlaneMemory();
      const again = askedBy();
      expect(await readAccessPlanes({ relay: again.relay(plane) } as never, community, [channel], signal, { me })).toHaveLength(3);
      // From an hour before the second read, not the first.
      for (const asks of again.asked.values()) expect(asks.every((f) => f.since! > Math.floor(start / 1000) + 3_000)).toBe(true);
    });

    it("places a stored wrap by the time stored with it, so junk that opens as nothing still buries a delivery after a launch", async () => {
      const then = Math.floor(Date.now() / 1000) - 3 * 3600;
      const [buried] = await deliveries(1, then, me, other);
      const plane = [buried, ...junk(MEMBER_WALK_REACH, (i) => then + 1 + i)];
      const deepOf = (got: PlaneOpened[]) => got.find((g) => g.opened.wrapId === buried.id)?.deep;
      expect(deepOf(await readAccessPlanes({ relay: askedBy().relay(plane) } as never, community, [channel], signal, { me }))).toBe(true);
      await storedKeys(`c2pw:${me}:`);

      clearAccessPlaneMemory();
      // Nothing arrived since: every wrap is the store's, junk and delivery alike.
      const again = askedBy();
      const got = await readAccessPlanes({ relay: again.relay(plane) } as never, community, [channel], signal, { me });
      for (const asks of again.asked.values()) expect(asks.every((f) => f.since !== undefined)).toBe(true);
      expect(deepOf(got)).toBe(true);
    });

    it("hands a member the deliveries the store holds before any relay answers", async () => {
      const now = Math.floor(Date.now() / 1000);
      const plane = await deliveries(2, now - 600, me, other);
      await readAccessPlanes({ relay: askedBy().relay(plane) } as never, community, [channel], signal, { me });
      await storedKeys(`c2pr:${me}:`);

      clearAccessPlaneMemory();
      // A relaunch onto relays that haven't answered yet: queued behind a busy connection.
      let answer!: () => void;
      const later = new Promise<void>((resolve) => (answer = resolve));
      const queued = (url: string) => {
        const answers = askedBy().relay(plane)(url);
        return { query: async (f: NostrFilter[]) => (await later, answers.query(f)) };
      };
      const handed = new Set<string>();
      const read = readAccessPlanes({ relay: queued } as never, community, [channel], signal, {
        partial: true,
        me,
        wanted: () => true,
        onOpened: (batch) => void batch.forEach((b) => handed.add(b.opened.wrapId ?? "")),
      });
      await vi.waitFor(() => expect(handed).toEqual(new Set(plane.map((e) => e.id))));
      answer();
      expect(await read).toHaveLength(2);
    });

    it("reads only what arrived since when two readers of the plane start at once", async () => {
      const now = Math.floor(Date.now() / 1000);
      const plane = await deliveries(3, now - 600, me, other);
      await readAccessPlanes({ relay: askedBy().relay(plane) } as never, community, [channel], signal, { me });
      await storedKeys(`c2pr:${me}:`);

      clearAccessPlaneMemory();
      // A launch mounts every reader of the planes together: a member's history and
      // writer-key reads, and a manager's duty.
      const again = askedBy();
      const got = await Promise.all([
        readAccessPlanes({ relay: again.relay(plane) } as never, community, [channel], signal, { partial: true, me }),
        readAccessPlanes({ relay: again.relay(plane) } as never, community, [channel], signal, { me }),
      ]);
      expect(got.map((g) => g.length)).toEqual([3, 3]);
      for (const [url, asks] of again.asked) {
        expect(asks.filter((f) => f.since === undefined), `${url} was read whole`).toEqual([]);
      }
    });

    it("reads a relay whole again once its stored read is past the whole-read window", async () => {
      const plane = await deliveries(2, Math.floor(Date.now() / 1000) - 600, me, other);
      await readAccessPlanes({ relay: askedBy().relay(plane) } as never, community, [channel], signal, { me });
      await storedKeys("c2pr:");
      clearAccessPlaneMemory();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 3_600_000);
      opens.count = 0;
      const again = askedBy();
      expect(await readAccessPlanes({ relay: again.relay(plane) } as never, community, [channel], signal, { me })).toHaveLength(2);
      for (const asks of again.asked.values()) expect(asks[0].since).toBeUndefined();
      // Read whole, but nothing is opened again.
      expect(opens.count).toBe(0);
    });

    /** {@link relayOver} that also counts (NIP-45), `skew` off the truth. */
    const counting = (events: NostrEvent[], seen: NostrFilter[], skew = 0, approximate = false) => ({
      ...relayOver(events, seen),
      count: async ([f]: NostrFilter[]) => ({ count: events.filter((e) => !f.authors || f.authors.includes(e.pubkey)).length + skew, ...(approximate ? { approximate } : {}) }),
    });

    it("renews a read past the whole-read window by its delta when the relay counts what that leaves held", async () => {
      const now = Math.floor(Date.now() / 1000);
      const plane = await deliveries(2, now - 600, me, other);
      await readAccessPlanes({ relay: () => counting(plane, []) } as never, community, [channel], signal, { me });
      await storedKeys("c2pr:");
      clearAccessPlaneMemory();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 3_600_000);
      plane.push(...(await deliveries(1, now + 7 * 3600, me, other)));
      const asked = new Map<string, NostrFilter[]>();
      const relay = (url: string) => counting(plane, asked.get(url) ?? (asked.set(url, []), asked.get(url)!));
      expect(await readAccessPlanes({ relay } as never, community, [channel], signal, { me })).toHaveLength(3);
      for (const asks of asked.values()) expect(asks.every((f) => f.since !== undefined)).toBe(true);
      // Renewed: the next read is a delta again, with no count.
      for (const asks of asked.values()) asks.length = 0;
      await readAccessPlanes({ relay } as never, community, [channel], signal, { me });
      for (const asks of asked.values()) expect(asks.every((f) => f.since !== undefined)).toBe(true);
    });

    it("reads whole a relay whose count differs from what a renewal would hold, or is only approximate", async () => {
      const plane = await deliveries(2, Math.floor(Date.now() / 1000) - 600, me, other);
      for (const [skew, approximate] of [[1, false], [0, true]] as const) {
        clearAccessPlaneMemory();
        await wipeStore();
        vi.restoreAllMocks();
        await readAccessPlanes({ relay: () => counting(plane, []) } as never, community, [channel], signal, { me });
        await storedKeys("c2pr:");
        clearAccessPlaneMemory();
        vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 3_600_000);
        const asked = new Map<string, NostrFilter[]>();
        const relay = (url: string) => counting(plane, asked.get(url) ?? (asked.set(url, []), asked.get(url)!), skew, approximate);
        expect(await readAccessPlanes({ relay } as never, community, [channel], signal, { me })).toHaveLength(2);
        for (const asks of asked.values()) expect(asks.some((f) => f.since === undefined)).toBe(true);
      }
    });

    it("stores a relay's read as soon as it ends, though its round returned without it", async () => {
      const plane = await deliveries(2, Math.floor(Date.now() / 1000) - 600, me, other);
      let release!: () => void;
      const late = new Promise<void>((resolve) => (release = resolve));
      const relay = (url: string) => {
        const answers = relayOver(plane, []);
        return url === "wss://c.test" ? { query: async (f: NostrFilter[]) => (await late, answers.query(f)) } : answers;
      };
      expect(await readAccessPlanes({ relay } as never, community, [channel], signal, { me })).toHaveLength(2);
      expect((await storedKeys(`c2pr:${me}:`)).length).toBe(2);
      release();
      await vi.waitFor(async () => expect((await storedKeys(`c2pr:${me}:`)).length).toBe(3));
    });

    it("goes on with a whole read cut off part-way from where it stopped, not from the top", async () => {
      const base = Math.floor(Date.now() / 1000) - 86_400;
      const plane = await realWraps(450, (i) => base + i);
      // The link drops two pages in: every relay's third page fails.
      const pages = new Map<string, number>();
      const cut = (url: string) => {
        const answers = relayOver(plane, []);
        return {
          query: async (f: NostrFilter[]) => {
            pages.set(url, (pages.get(url) ?? 0) + 1);
            return pages.get(url)! > 2 ? Promise.reject(new Error(`${url} dropped`)) : answers.query(f);
          },
        };
      };
      await expect(readAccessPlanes({ relay: cut } as never, community, [channel], signal, { me })).rejects.toThrow();
      const walks = (await getArmadaDB().kv.list<{ u?: number; p?: number }>({ prefix: `c2pr:${me}:` })).map(({ value }) => value);
      expect(walks).toHaveLength(3);
      expect(walks.every((w) => w.u !== undefined && w.p === 2)).toBe(true);

      clearAccessPlaneMemory();
      opens.count = 0;
      const asked = new Map<string, NostrFilter[]>();
      const relay = (url: string) => relayOver(plane, asked.get(url) ?? (asked.set(url, []), asked.get(url)!));
      expect(await readAccessPlanes({ relay } as never, community, [channel], signal, { me })).toHaveLength(450);
      // What arrived since the walk began, then on from its last page: never the plane's top again.
      for (const asks of asked.values()) expect(asks.filter((f) => f.since === undefined && f.until === undefined)).toEqual([]);
      // Only the wraps the first walk never reached are opened.
      expect(opens.count).toBeLessThanOrEqual(450 - 399);
    }, 60_000);

    it("reads whole a relay whose stored read names an opening the store lost", async () => {
      const plane = await deliveries(2, Math.floor(Date.now() / 1000) - 600, me, other);
      await readAccessPlanes({ relay: askedBy().relay(plane) } as never, community, [channel], signal, { me });
      const [lost] = await storedKeys(`c2pw:${me}:`);
      await getArmadaDB().kv.delete(lost);
      clearAccessPlaneMemory();
      const again = askedBy();
      expect(await readAccessPlanes({ relay: again.relay(plane) } as never, community, [channel], signal, { me })).toHaveLength(2);
      for (const asks of again.asked.values()) expect(asks[0].since).toBeUndefined();
    });

    it("stores nothing for a read without an account, nor for another account's", async () => {
      const plane = await deliveries(2, Math.floor(Date.now() / 1000) - 600, me, other);
      await readAccessPlanes({ relay: askedBy().relay(plane) } as never, community, [channel], signal);
      expect(await storedKeys("c2p")).toEqual([]);
      await readAccessPlanes({ relay: askedBy().relay(plane) } as never, community, [channel], signal, { me });
      clearAccessPlaneMemory();
      const theirs = askedBy();
      await readAccessPlanes({ relay: theirs.relay(plane) } as never, community, [channel], signal, { me: other });
      for (const asks of theirs.asked.values()) expect(asks[0].since).toBeUndefined();
    });
  });
});

/**
 * A relay that reconciles (NIP-77) as `VerifiedRelay.negentropy` does with one, the client's
 * engine against `negentropyRelay`, and answers by-id fetches; `refuses` makes it one that won't,
 * `gate` one that refuses its first reconciliation until AUTH, as relay.dreamith.to does,
 * `stalls` one that never answers a fetch, as a stalled socket, and `lagMs` one that answers
 * a reconciliation that late.
 */
function reconcilingRelay(events: NostrEvent[], seen: NostrFilter[], o: { refuses?: boolean; gate?: { refused: number; reason?: string }; stalls?: boolean; lagMs?: number } = {}) {
  const relay = relayOver(events, seen);
  return {
    query: (filters: NostrFilter[]) => (o.stalls && filters[0].ids ? (seen.push(filters[0]), new Promise<never>(() => undefined)) : relay.query(filters)),
    negentropy: async (filter: NostrFilter, items: Iterable<{ id: string; at: number }>) => {
      if (o.refuses) throw new Error("negentropy: blocked");
      if (o.lagMs) await new Promise((r) => setTimeout(r, o.lagMs));
      if (o.gate && o.gate.refused++ === 0) throw new Error(`negentropy: ${o.gate.reason ?? "auth-required: all authors or all #p tags must be authenticated"}`);
      const storage = new nip77.NegentropyStorageVector();
      for (const { id, at } of items) storage.insert(at, id);
      storage.seal();
      const client = new nip77.Negentropy(storage, 40_000);
      const relay = negentropyRelay(events.filter((e) => filter.authors!.includes(e.pubkey)));
      const need: string[] = [];
      const have: string[] = [];
      for (let msg: string | null = client.initiate(); msg; ) msg = client.reconcile(relay.reconcile(msg), (id) => void have.push(id), (id) => void need.push(id));
      return { need, have };
    },
  };
}

describe("reading a plane by NIP-77", () => {
  const me = "aa".repeat(32);
  const other = "cc".repeat(32);
  let mode = "early";

  beforeEach(async () => {
    clearAccessPlaneMemory();
    await wipeStore();
    vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "armada:planeSync" ? mode : null) });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** A member's read until its delivery lands: what it was handed, and when. */
  async function collect(
    events: NostrEvent[],
    asked: Map<string, NostrFilter[]>,
    o: { refuses?: (url: string) => boolean; gate?: (url: string) => { refused: number; reason?: string }; stalls?: (url: string) => boolean; lagMs?: (url: string) => number } = {},
  ) {
    const handed: string[] = [];
    let owed = true;
    const nostr = {
      relay: (url: string) =>
        reconcilingRelay(events, asked.get(url) ?? (asked.set(url, []), asked.get(url)!), { refuses: o.refuses?.(url), gate: o.gate?.(url), stalls: o.stalls?.(url), lagMs: o.lagMs?.(url) }),
    };
    await readAccessPlanes(nostr as never, community, [channel], signal, {
      partial: true,
      me,
      wanted: () => owed,
      onOpened: (batch) => {
        for (const { opened } of batch) {
          handed.push(opened.wrapId ?? "");
          const d = parseDelivery(opened);
          if (d?.blobs.some((b) => b.locator === myLocator(d.deliverer, me, channel, 1n))) owed = false;
        }
      },
    });
    return { handed, owed };
  }
  const fetched = (asked: Map<string, NostrFilter[]>) => [...asked.values()].flat().flatMap((f) => f.ids ?? []);

  /** A relay reconciling over `events`, its by-id answers (`query`) as given. */
  const reconciling = (events: NostrEvent[], query: (f: NostrFilter) => NostrEvent[], fail?: () => string | undefined) => ({
    query: async ([f]: NostrFilter[]) => query(f),
    negentropy: async (_f: NostrFilter, items: Iterable<{ id: string; at: number }>) => {
      const reason = fail?.();
      if (reason) throw new Error(`negentropy: ${reason}`);
      const storage = new nip77.NegentropyStorageVector();
      for (const { id, at } of items) storage.insert(at, id);
      storage.seal();
      const neg = new nip77.Negentropy(storage, 60_000);
      const [need, have]: [string[], string[]] = [[], []];
      const relay = negentropyRelay(events);
      for (let q: string | null = neg.initiate(); q !== null; ) q = neg.reconcile(relay.reconcile(q), (h) => void have.push(h), (n) => void need.push(n));
      return { need, have };
    },
  });
  const byId = (events: NostrEvent[], f: NostrFilter) => events.filter((e) => f.ids?.includes(e.id));
  const solo = { ...community, relays: ["wss://solo.test"] } as unknown as Community;
  const dutyOpts = { me: "aa".repeat(32) };

  it("asks again for what a relay named and didn't hand over, however few it answers at a time", async () => {
    clearAccessPlaneMemory();
    await wipeStore();
    const at = Math.floor(Date.now() / 1000) - 50_000;
    const events = await realWraps(450, (i) => at + i);
    const relay = reconciling(events, (f) => byId(events, f).slice(0, 100));
    const got = await readAccessPlanes({ relay: () => relay } as never, solo, [channel], signal, dutyOpts);
    expect(got).toHaveLength(450);
    expect(got[0].floor).toBeUndefined();
  }, 60_000);

  it("reads as complete only down to the newest wrap a relay named and won't hand over", async () => {
    clearAccessPlaneMemory();
    await wipeStore();
    const at = Math.floor(Date.now() / 1000) - 50_000;
    const events = await realWraps(30, (i) => at + i * 10);
    let withheld: string | undefined = events[20].id;
    const relay = reconciling(events, (f) => byId(events, f).filter((e) => e.id !== withheld));
    const nostr = { relay: () => relay } as never;
    const got = await readAccessPlanes(nostr, solo, [channel], signal, dutyOpts);
    expect(got).toHaveLength(29);
    expect(got[0].floor).toBe(at + 210 + 1);
    withheld = undefined;
    const after = await readAccessPlanes(nostr, solo, [channel], signal, dutyOpts);
    expect(after).toHaveLength(30);
    expect(after[0].floor).toBeUndefined();
  }, 60_000);

  it("takes the newest of a plane past one pass's budget, and the rest the next time", async () => {
    clearAccessPlaneMemory();
    await wipeStore();
    const at = Math.floor(Date.now() / 1000) - 50_000;
    const events = junk(16_300, (i) => at + i);
    const index = new Map(events.map((e) => [e.id, e]));
    let paged = 0;
    const relay = reconciling(events, (f) => {
      if (!f.ids) paged++;
      return (f.ids ?? []).flatMap((id) => index.get(id) ?? []);
    });
    const nostr = { relay: () => relay } as never;
    await readAccessPlanes(nostr, solo, [channel], signal, dutyOpts);
    expect(planeReadsHeld().wraps).toBe(16_000);
    await readAccessPlanes(nostr, solo, [channel], signal, dutyOpts);
    expect(planeReadsHeld().wraps).toBe(16_300);
    expect(paged).toBe(0);
  }, 300_000);

  it("asks a relay that only failed to answer again soon, and one that has it disabled not for an hour", async () => {
    for (const [reason, seconds, again] of [["no answer", 45, true], ["connection lost", 45, true], ["blocked", 45, false], ["notice: ERROR: bad msg: negentropy disabled", 30 * 60, false]] as const) {
      vi.restoreAllMocks();
      clearAccessPlaneMemory();
      await wipeStore();
      let tries = 0;
      const relay = reconciling([], () => [], () => (tries++ === 0 ? reason : undefined));
      const nostr = { relay: () => relay } as never;
      await readAccessPlanes(nostr, solo, [channel], signal, dutyOpts);
      const then = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(then + seconds * 1000);
      await readAccessPlanes(nostr, solo, [channel], signal, dutyOpts);
      expect([reason, tries > 1]).toEqual([reason, again]);
    }
    vi.restoreAllMocks();
  });

  it("takes the newest wraps itself when the relay that claimed them is refused, rather than the rest of the plane first", async () => {
    clearAccessPlaneMemory();
    await wipeStore();
    const me = "aa".repeat(32);
    const now = Math.floor(Date.now() / 1000);
    const [key] = await deliveries(1, now, me, "cc".repeat(32));
    const events = [key, ...junk(1_000, (i) => now - 100_000 + i)];
    let owed = true;
    let fetched = 0;
    const asks: string[][] = [];
    const good = reconciling(events, (f) => {
      asks.push(f.ids ?? []);
      const got = byId(events, f);
      fetched += got.length;
      return got;
    });
    // Claims the newest wraps before the other names any, then has its fetch refused.
    const flaky = { ...good, query: async () => {
      await new Promise((r) => setTimeout(r, 30));
      throw new Error("closed: rate-limited: slow down");
    } };
    const slow = { ...good, negentropy: async (...a: Parameters<typeof good.negentropy>) => (await new Promise((r) => setTimeout(r, 10)), good.negentropy(...a)) };
    const two = { ...community, relays: ["wss://flaky.test", "wss://good.test"] } as unknown as Community;
    await readAccessPlanes({ relay: (url: string) => (url === "wss://flaky.test" ? flaky : slow) } as never, two, [channel], signal, {
      me,
      partial: true,
      wanted: () => owed,
      onOpened: (got) => void (owed &&= !got.some((g) => g.opened.wrapId === key.id)),
    });
    expect(owed).toBe(false);
    expect(fetched).toBeLessThan(100);
  }, 60_000);

  it("pages no further off a relay that missed the key than its first probe while a slower one still has its own to answer", async () => {
    mode = "early";
    const [key] = await deliveries(1, 9_000, me, other);
    const flood = junk(1_000, (i) => 1_000 + i);
    const asked = new Map<string, NostrFilter[]>();
    const relayFor = (url: string) => {
      const seen = asked.get(url) ?? (asked.set(url, []), asked.get(url)!);
      return url === "wss://stale.test" ? reconcilingRelay(flood, seen) : reconcilingRelay([key, ...flood], seen, { lagMs: 300 });
    };
    const two = { ...community, relays: ["wss://stale.test", "wss://holder.test"] } as unknown as Community;
    let owed = true;
    await readAccessPlanes({ relay: relayFor } as never, two, [channel], signal, {
      partial: true,
      me,
      wanted: () => owed,
      onOpened: (batch) => void (owed &&= !batch.some((b) => b.opened.wrapId === key.id)),
    });
    expect(owed).toBe(false);
    expect((asked.get("wss://stale.test") ?? []).flatMap((f) => f.ids ?? []).length).toBeLessThanOrEqual(4);
  }, 60_000);

  it("asks a relay for two reconciliations at a time", async () => {
    const ids = Array.from({ length: 9 }, () => bytesToHex(randomBytes(32)));
    const open = new Map<string, number>();
    let most = 0;
    const nostr = {
      relay: (url: string) => ({
        query: async () => [],
        negentropy: async () => {
          open.set(url, (open.get(url) ?? 0) + 1);
          most = Math.max(most, open.get(url)!);
          if (open.get(url)! > 2) throw new Error("negentropy: blocked: too many open negentropy sessions");
          await new Promise((r) => setTimeout(r, 2));
          open.set(url, open.get(url)! - 1);
          return { need: [], have: [] };
        },
      }),
    };
    clearAccessPlaneMemory();
    await readAccessPlanes(nostr as never, community, ids, signal, { me: "aa".repeat(32), partial: true, wanted: () => true });
    expect(most).toBe(2);
  });

  it("finds a member's key below what a walk reaches, fetching each wrap once across relays", async () => {
    mode = "early";
    const [key] = await deliveries(1, 1_000, me, other);
    const above = junk(MEMBER_WALK_REACH + 220, (i) => 2_000 + i);
    const asked = new Map<string, NostrFilter[]>();
    const { handed, owed } = await collect([key, ...above], asked);
    expect(owed).toBe(false);
    expect(handed).toContain(key.id);
    const ids = fetched(asked);
    expect(ids).toHaveLength(new Set(ids).size);
    expect(new Set(ids).size).toBe(above.length + 1);
    // Nothing read by pages: every relay reconciled.
    expect([...asked.values()].flat().every((f) => f.ids !== undefined)).toBe(true);
  }, 60_000);

  it("stops fetching once a member's key has landed, newest first", async () => {
    mode = "early";
    const [key] = await deliveries(1, 9_000, me, other);
    const below = junk(1_000, (i) => 1_000 + i);
    const asked = new Map<string, NostrFilter[]>();
    expect((await collect([key, ...below], asked)).owed).toBe(false);
    // The key was the newest: only a walk's first probe page went out, each relay's newest few.
    expect(fetched(asked).length).toBeLessThanOrEqual(3 * 4);
    expect(fetched(asked).filter((id) => id === key.id)).toHaveLength(1);
  }, 60_000);

  it("reconciles no plane a member is owed nothing on, as a walk asks nothing of one", async () => {
    mode = "early";
    const plane = junk(50, (i) => 1_000 + i);
    const asked = new Map<string, NostrFilter[]>();
    const reconciled: string[] = [];
    const nostr = {
      relay: (url: string) => {
        const relay = reconcilingRelay(plane, asked.get(url) ?? (asked.set(url, []), asked.get(url)!));
        return { ...relay, negentropy: (filter: NostrFilter, items: Iterable<{ id: string; at: number }>) => (reconciled.push(url), relay.negentropy(filter, items)) };
      },
    };
    await readAccessPlanes(nostr as never, community, [channel], signal, { partial: true, me, wanted: () => false });
    expect(reconciled).toEqual([]);
    expect([...asked.values()].flat()).toEqual([]);
  }, 30_000);

  it("hands a member nothing until the plane is synced, as Vector's store does", async () => {
    mode = "vector";
    const [key] = await deliveries(1, 9_000, me, other);
    const below = junk(500, (i) => 1_000 + i);
    const asked = new Map<string, NostrFilter[]>();
    const { handed } = await collect([key, ...below], asked);
    expect(handed).toContain(key.id);
    expect(new Set(fetched(asked)).size).toBe(below.length + 1);
  }, 60_000);

  it("reads a relay that won't reconcile by pages", async () => {
    mode = "early";
    const [key] = await deliveries(1, 9_000, me, other);
    const asked = new Map<string, NostrFilter[]>();
    const { owed } = await collect([key, ...junk(20, (i) => 1_000 + i)], asked, { refuses: () => true });
    expect(owed).toBe(false);
    expect(fetched(asked)).toEqual([]);
  }, 30_000);

  it("reconciles again once a relay that wanted AUTH has it, rather than reading by pages", async () => {
    mode = "early";
    const [key] = await deliveries(1, 9_000, me, other);
    const asked = new Map<string, NostrFilter[]>();
    const gates = new Map<string, { refused: number }>();
    const gate = (url: string) => gates.get(url) ?? (gates.set(url, { refused: 0 }), gates.get(url)!);
    expect((await collect([key, ...junk(20, (i) => 1_000 + i)], asked, { gate })).owed).toBe(false);
    // The read ends with a majority; the last relay's second reconciliation may still be due.
    await vi.waitFor(() => {
      expect(gates.size).toBe(community.relays.length);
      for (const g of gates.values()) expect(g.refused).toBe(2);
    });
    expect([...asked.values()].flat().every((f) => f.ids !== undefined)).toBe(true);
  }, 30_000);

  it("asks a relay that refused for a rate limit again shortly, rather than reading it by pages", async () => {
    mode = "early";
    const [key] = await deliveries(1, 9_000, me, other);
    const asked = new Map<string, NostrFilter[]>();
    const gates = new Map<string, { refused: number; reason: string }>();
    const gate = (url: string) => gates.get(url) ?? (gates.set(url, { refused: 0, reason: "rate-limited: slow down" }), gates.get(url)!);
    expect((await collect([key, ...junk(20, (i) => 1_000 + i)], asked, { gate })).owed).toBe(false);
    await vi.waitFor(() => {
      expect(gates.size).toBe(community.relays.length);
      for (const g of gates.values()) expect(g.refused).toBe(2);
    }, { timeout: 5_000 });
    expect([...asked.values()].flat().every((f) => f.ids !== undefined)).toBe(true);
  }, 30_000);

  it("takes a batch another relay stalled on once a walk would call it stalled", async () => {
    mode = "early";
    const [key] = await deliveries(1, 9_000, me, other);
    const asked = new Map<string, NostrFilter[]>();
    const started = Date.now();
    // a.test reconciles first, takes the probe page holding the key, and never answers it.
    const stalls = (url: string) => url === "wss://a.test";
    const { owed } = await collect([key, ...junk(20, (i) => 1_000 + i)], asked, { stalls, lagMs: (url) => (stalls(url) ? 0 : 20) });
    expect(owed).toBe(false);
    expect(asked.get("wss://a.test")?.[0]?.ids?.[0]).toBe(key.id);
    expect(fetched(asked).filter((id) => id === key.id)).toHaveLength(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(5_000);
  }, 30_000);

  it("syncs a duty's read whole, and the next asks the relay only for what arrived since", async () => {
    mode = "early";
    const plane = [...(await deliveries(2, 1_000, me, other)), ...junk(300, (i) => 2_000 + i)];
    const asked = new Map<string, NostrFilter[]>();
    const nostr = { relay: (url: string) => reconcilingRelay(plane, asked.get(url) ?? (asked.set(url, []), asked.get(url)!)) };
    expect(await readAccessPlanes(nostr as never, community, [channel], signal, { me })).toHaveLength(2);
    expect(new Set(fetched(asked)).size).toBe(plane.length);

    asked.clear();
    const [late] = await deliveries(1, 5_000, me, other);
    plane.push(late);
    expect(await readAccessPlanes(nostr as never, community, [channel], signal, { me })).toHaveLength(3);
    expect(fetched(asked)).toEqual([late.id]);
  }, 60_000);

  it("stores a relay's synced read as soon as it ends, though its round returned without it", async () => {
    const plane = await deliveries(2, Math.floor(Date.now() / 1000) - 600, me, other);
    let release!: () => void;
    const late = new Promise<void>((resolve) => (release = resolve));
    const nostr = {
      relay: (url: string) => {
        const relay = reconcilingRelay(plane, []);
        if (url !== "wss://c.test") return relay;
        return { ...relay, negentropy: async (filter: NostrFilter, items: Iterable<{ id: string; at: number }>) => (await late, relay.negentropy(filter, items)) };
      },
    };
    expect(await readAccessPlanes(nostr as never, community, [channel], signal, { me })).toHaveLength(2);
    expect((await storedKeys(`c2pr:${me}:`)).length).toBe(2);
    release();
    await vi.waitFor(async () => expect((await storedKeys(`c2pr:${me}:`)).length).toBe(3));
  }, 30_000);

  it("fetches nothing again off a relay that reconciles once another's sync of the plane has ended", async () => {
    mode = "early";
    const plane = [...(await deliveries(2, 1_000, me, other)), ...junk(300, (i) => 2_000 + i)];
    const asked = new Map<string, NostrFilter[]>();
    const lagMs = (url: string) => community.relays.indexOf(url) * 50;
    const nostr = { relay: (url: string) => reconcilingRelay(plane, asked.get(url) ?? (asked.set(url, []), asked.get(url)!), { lagMs: lagMs(url) }) };
    const opened = await readAccessPlanes(nostr as never, community, [channel], signal, { me });
    expect(opened).toHaveLength(2);
    // A relay a majority didn't wait for is still read, and records the plane all the same.
    await vi.waitFor(() => expect(asked.size).toBe(community.relays.length));
    await new Promise((r) => setTimeout(r, 200));
    expect(fetched(asked)).toHaveLength(plane.length);
    expect(new Set(fetched(asked)).size).toBe(plane.length);
  }, 60_000);
});
