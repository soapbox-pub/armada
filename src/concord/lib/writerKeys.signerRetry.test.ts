/**
 * When a writer key blob the signer gave nothing for is put to it again. A
 * decline waits the hour, whichever signer said it. Any other failure (a
 * timeout, no connection) is asked again once the signer answers a decrypt,
 * and no sooner than five minutes: a timeout can't tell a bunker that was away
 * from a prompt the user left, and only the first should be asked again unprompted.
 */
import { NSecSigner } from "@nostrify/nostrify";
import type { NostrEvent, NostrSigner } from "@nostrify/nostrify";
import { IDBFactory } from "fake-indexeddb";
import { generateSecretKey, getPublicKey } from "nostr-tools";
import { decrypt as nip44Decrypt, getConversationKey } from "nostr-tools/nip44";
import { afterEach, expect, it, vi } from "vitest";

import type { ParsedDelivery } from "@/concord/lib/delivery";
import type { Community } from "@/concord/lib/types";
import { Nip46Signer } from "@/lib/nip46Signer";
import type { Nip46Transport } from "@/lib/nip46Transport";

import actors from "./fixtures/cord25/writers.actors.json";
import fixture from "./fixtures/cord25/writers.json";

type Decrypt = (pk: string, w: string) => Promise<string>;

afterEach(() => vi.restoreAllMocks());

/** Fresh modules and store per test: held keys, refused blobs and the signer's last answer are module state. */
async function setup() {
  vi.resetModules();
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  const { foldControlState, openControlWraps } = await import("@/concord/lib/control");
  const { accessPlane, parseDelivery } = await import("@/concord/lib/delivery");
  const { controlGroupKey, hex32 } = await import("@/concord/lib/derive");
  const { openWrap } = await import("@/concord/lib/stream");
  const wk = await import("@/concord/lib/writerKeys");
  const { AppSigner } = await import("@/lib/AppSigner");
  await wk.writerKeysReady();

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
  const working: Decrypt = async (pk, w) => nip44Decrypt(w, getConversationKey(memberSk, pk));

  let now = 1_900_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const asked: string[] = [];
  /** The member's signer as the app holds it: an AppSigner over `upstream`. */
  const appSigner = (upstream: Decrypt) =>
    new AppSigner({ getPublicKey: async () => actors.member, nip44: { encrypt: async () => "", decrypt: upstream } } as unknown as NostrSigner, actors.member);
  const counted = (decrypt: Decrypt): Decrypt => async (pk, w) => {
    asked.push(w);
    return decrypt(pk, w);
  };
  return {
    asked,
    minutes: (n: number) => { now += n * 60_000; },
    poll: (decrypt: Decrypt) => wk.adoptWriterDeliveries(deliveries, folded, community.id, actors.general, actors.member, counted(decrypt)),
    retry: (decrypt: Decrypt) => wk.retryUndecryptedWriterKey(folded, community.id, actors.general, actors.member, counted(decrypt)),
    canPost: () => wk.canPostIn(folded, community.id, actors.general, actors.member),
    /** Some other decrypt the signer answers (a DM, the community list). */
    signerAnswers: () => appSigner(async () => "elsewhere").nip44!.decrypt("ab".repeat(32), `other-${now}`),
    appSigner,
    working,
  };
}

/** A real Nip46Signer against an in-memory bunker that replies `answer` to everything, or never. */
function bunker(answer: { error: string } | null): Nip46Signer {
  const clientSk = generateSecretKey();
  const bunkerSk = generateSecretKey();
  const bunkerSigner = new NSecSigner(bunkerSk);
  const clientPubkey = getPublicKey(clientSk);
  const listeners = new Set<(e: NostrEvent) => void>();
  const transport = {
    req(_f: unknown, opts?: { signal?: AbortSignal }) {
      const queue: NostrEvent[] = [];
      let wake: (() => void) | undefined;
      let ended = false;
      const l = (e: NostrEvent) => { queue.push(e); wake?.(); };
      listeners.add(l);
      opts?.signal?.addEventListener("abort", () => { ended = true; listeners.delete(l); wake?.(); }, { once: true });
      return {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            while (queue.length) yield ["EVENT", "sub", queue.shift()!];
            if (ended) return;
            await new Promise<void>((r) => { wake = r; });
          }
        },
      };
    },
    async event(event: NostrEvent) {
      if (!answer) return;
      const req = JSON.parse(await bunkerSigner.nip44.decrypt(clientPubkey, event.content)) as { id: string };
      const content = await bunkerSigner.nip44.encrypt(clientPubkey, JSON.stringify({ id: req.id, ...answer }));
      const reply = await bunkerSigner.signEvent({ kind: 24133, content, created_at: Math.floor(Date.now() / 1000), tags: [["p", clientPubkey]] });
      for (const l of listeners) l(reply);
    },
  };
  return new Nip46Signer({
    transport: transport as unknown as Nip46Transport,
    bunkerPubkey: getPublicKey(bunkerSk),
    clientSigner: new NSecSigner(clientSk),
    attemptTimeoutMs: 20,
    attempts: 2,
  });
}

/** What a bunker's nip44_decrypt throws, taken on the real clock before any test mocks it. */
function bunkerError(answer: { error: string } | null): Promise<unknown> {
  return bunker(answer).nip44.decrypt("ab".repeat(32), "x").then(
    () => { throw new Error("expected the bunker to fail"); },
    (err: unknown) => err,
  );
}

const declines: [string, () => Promise<unknown>][] = [
  ["a NIP-07 provider", async () => new DOMException("User rejected the request", "NotAllowedError")],
  ["a NIP-46 bunker", () => bunkerError({ error: "user rejected" })],
  ["a NIP-55 signer", async () => Object.assign(new Error("Rejected by signer"), { code: "REJECTED" })],
];

for (const [signer, makeError] of declines) {
  it(`waits the hour after a decline from ${signer}, even once the signer answers again`, async () => {
    const err = await makeError();
    const t = await setup();
    await t.poll(async () => { throw err; });
    const first = t.asked.length;
    expect(first).toBeGreaterThan(0);

    t.minutes(6);
    await t.signerAnswers();
    await t.poll(t.working);
    expect(t.asked.length).toBe(first);

    t.minutes(55);
    await t.poll(t.working);
    expect(t.canPost()).toBe(true);
  });
}

const failures: [string, () => Promise<unknown>][] = [
  ["a bunker request no one answered", () => bunkerError(null)],
  ["a signer that isn't connected", async () => new Error("signer not connected")],
];

for (const [label, makeError] of failures) {
  it(`asks again after ${label} once the signer answers, not on a timer`, async () => {
    const err = await makeError();
    const t = await setup();
    await t.poll(async () => { throw err; });
    const first = t.asked.length;

    // Away, or a prompt left unanswered: nothing says which, so nothing is asked.
    t.minutes(30);
    await t.poll(t.working);
    expect(t.asked.length).toBe(first);

    // It answered something else: it's back, and the key is taken without a click.
    await t.signerAnswers();
    await t.poll(t.working);
    expect(t.canPost()).toBe(true);
  });
}

it("waits five minutes after a failure even when the signer answers at once", async () => {
  const t = await setup();
  await t.poll(async () => { throw new Error("signer not connected"); });
  const first = t.asked.length;
  t.minutes(1);
  await t.signerAnswers();
  t.minutes(2);
  await t.poll(t.working);
  expect(t.asked.length).toBe(first);
  t.minutes(2);
  await t.poll(t.working);
  expect(t.canPost()).toBe(true);
});

it("asks the signer once when Try again lands while a poll's decrypt is waiting", async () => {
  const t = await setup();
  await t.poll(async () => { throw new Error("signer not connected"); });
  t.minutes(6);
  await t.signerAnswers();

  // The poll's prompt is up when the member clicks Try again: AppSigner joins the two.
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let upstream = 0;
  const signer = t.appSigner(async (pk, w) => { upstream++; await gate; return t.working(pk, w); });
  const decrypt: Decrypt = (pk, w) => signer.nip44!.decrypt(pk, w);
  const polling = t.poll(decrypt);
  const retrying = t.retry(decrypt);
  await new Promise((r) => setTimeout(r, 10));
  release();
  await Promise.all([polling, retrying]);

  expect(t.canPost()).toBe(true);
  expect(upstream).toBe(new Set(t.asked).size);
});
