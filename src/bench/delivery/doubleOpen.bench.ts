/**
 * How many wrap openings `readAccessPlanes` spends on one read, with and without the
 * per-page hand-off (`onOpened`): five relays serving the same plane at once.
 */
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate } from "nostr-tools/pure";
import { expect, it, vi } from "vitest";

const opens = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/concord/lib/stream", async (orig) => {
  const real = await orig<typeof import("@/concord/lib/stream")>();
  return { ...real, openWrapsBatched: (...a: Parameters<typeof real.openWrapsBatched>) => ((opens.count += a[0].length), real.openWrapsBatched(...a)) };
});

const { clearAccessPlaneMemory, readAccessPlanes } = await import("@/concord/hooks/useChannelAccess");
const { accessPlane } = await import("@/concord/lib/delivery");
const { KIND_SEAL_ENCRYPTED } = await import("@/concord/lib/kinds");
const { buildRumor, sealRumor, wrapSeal, clearOpenedWrapMemory } = await import("@/concord/lib/stream");
const { Relays } = await import("./net");

it("openings per read, with and without onOpened", { timeout: 600_000 }, async () => {
  const root = randomBytes(32);
  const channel = bytesToHex(randomBytes(32));
  const relays = ["wss://a", "wss://b", "wss://c", "wss://d", "wss://e"];
  const community = { id: randomBytes(32), idHex: "c0", owner: "00".repeat(32), root, rootEpoch: 0n, heldRoots: [], privateChannels: [], relays } as never;
  const plane = accessPlane(community, Buffer.from(channel, "hex"));
  const sk = generateSecretKey();
  const signer = { signEvent: async (t: EventTemplate) => finalizeEvent(t, sk) };
  const now = Math.floor(Date.now() / 1000) - 86_400;
  const wraps = await Promise.all(
    Array.from({ length: 60 }, async (_, i) => {
      const rumor = buildRumor({ kind: 3303, content: "x".repeat(30_000) + i, tags: [], pubkey: getPublicKey(sk), createdAtSecs: now + i });
      return wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, plane, signer), plane, { createdAt: now + i });
    }),
  );
  const net = new Relays(relays);
  net.publish(wraps);
  const results: Record<string, { opens: number; ms: number }> = {};
  for (const mode of ["no onOpened", "onOpened", "no onOpened", "onOpened"]) {
    clearAccessPlaneMemory();
    clearOpenedWrapMemory();
    opens.count = 0;
    const t = performance.now();
    await readAccessPlanes(net.pool() as never, community, [channel], new AbortController().signal, { partial: true, ...(mode === "onOpened" ? { onOpened: () => undefined } : {}) });
    results[mode] = { opens: opens.count, ms: Math.round(performance.now() - t) };
  }
  console.log("[bench] doubleOpen", JSON.stringify({ unique: wraps.length, ...results }));
  expect(results["no onOpened"].opens).toBe(wraps.length);
});
