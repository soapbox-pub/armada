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

import { clearAccessPlaneMemory, PLANE_READS_MAX_WRAPS, planeReadsHeld, readAccessPlanes } from "@/concord/hooks/useChannelAccess";
import { accessPlane } from "@/concord/lib/delivery";
import { KIND_SEAL_ENCRYPTED } from "@/concord/lib/kinds";
import { buildRumor, sealRumor, wrapSeal } from "@/concord/lib/stream";
import type { Community } from "@/concord/lib/types";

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

/** A relay answering like strfry: newest first, ties by id, `limit` honored up to `cap`. */
function relayOver(events: NostrEvent[], seen: NostrFilter[], cap = Infinity) {
  return {
    query: async ([f]: NostrFilter[]) => {
      seen.push(f);
      return events
        .filter((e) => (!f.authors || f.authors.includes(e.pubkey)) && (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until))
        .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
        .slice(0, Math.min(f.limit ?? Infinity, cap));
    },
  };
}

const signal = new AbortController().signal;

describe("readAccessPlanes", () => {
  beforeEach(() => clearAccessPlaneMemory());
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
  }, 60_000);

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
});
