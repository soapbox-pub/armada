// @vitest-environment jsdom
/**
 * The NIP-17 history walk's sync trace, and the `dm17hist:` topic's account of when the
 * walk goes on (run through the scheduler by useDm17HistoryWalk, hence the DOM).
 */
import { renderHook } from "@testing-library/react";
import { getConversationKey, decrypt as nip44Decrypt, encrypt as nip44Encrypt } from "nostr-tools/nip44";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { EventTemplate } from "nostr-tools/pure";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

// What useDm17HistoryWalk reads, and the topics the handler queues again.
const h = vi.hoisted(() => ({
  nostr: undefined as unknown,
  user: undefined as unknown,
  config: { dmRelays: [] as string[], useAppRelays: false, appRelays: [] as string[], dmsDisabled: false },
  published: [] as string[],
  invalidated: [] as string[],
}));
vi.mock("@nostrify/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nostrify/react")>()),
  useNostr: () => ({ nostr: h.nostr }),
}));
vi.mock("@/hooks/useCurrentUser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useCurrentUser")>()),
  useCurrentUser: () => ({ user: h.user }),
}));
vi.mock("@/hooks/useAppContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useAppContext")>()),
  useAppContext: () => ({ config: h.config }),
}));
vi.mock("@/hooks/useDmRelayList", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDmRelayList")>()),
  useDmRelayList: () => ({ relays: h.published }),
}));
vi.mock("@/sync/syncManager", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/sync/syncManager")>();
  return {
    ...real,
    invalidateSyncTopic: (topic: string) => {
      h.invalidated.push(topic);
      real.invalidateSyncTopic(topic);
    },
  };
});

import { useDm17HistoryWalk, walkDm17History } from "@/hooks/useDm17";
import { markBootPainted } from "@/lib/bootGate";
import { readDm17Cursor } from "@/lib/nip17/dm17Store";
import { wrapDmSeal, type Dm17Signer } from "@/lib/nip17/protocol";
import { normalizeRelayUrl } from "@/lib/platform";
import { syncState } from "@/sync/syncManager";

function rawSigner(sk: Uint8Array): Dm17Signer {
  return {
    signEvent: async (template: EventTemplate) => finalizeEvent(template, sk),
    nip44: {
      encrypt: async (pubkey: string, plaintext: string) => nip44Encrypt(plaintext, getConversationKey(sk, pubkey)),
      decrypt: async (pubkey: string, ciphertext: string) => nip44Decrypt(ciphertext, getConversationKey(sk, pubkey)),
    },
  };
}

/** A wrap nothing can open: anyone can publish one, dated as they like. */
const junk = (id: string, createdAt: number): NostrEvent => ({
  id: id.padEnd(64, "0"),
  pubkey: "1".repeat(64),
  created_at: createdAt,
  kind: 1059,
  tags: [["p", "2".repeat(64)]],
  content: "ciphertext",
  sig: "3".repeat(128),
});

const series = (prefix: string, n: number, from: number) =>
  Array.from({ length: n }, (_, i) => junk(`${prefix}${i.toString(16).padStart(4, "0")}`, from + i));

/** A relay honoring since/until/limit newest-first, capping `limit` at `cap`. */
function pagingRelay(events: NostrEvent[], cap = Infinity) {
  const asked: NostrFilter[] = [];
  const query = async (filters: NostrFilter[]) => {
    const f = filters[0];
    asked.push(f);
    return events
      .filter((e) => (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until))
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, Math.min(f.limit ?? Infinity, cap));
  };
  return { asked, query };
}

function walkCtx(pool: unknown, sk: Uint8Array, relays: string[], signer: Dm17Signer = rawSigner(sk)) {
  return { nostr: pool as never, signer: signer as never, self: getPublicKey(sk), method: "nsec", relays };
}

/** A sealed `plaintext` addressed to `recipientPk`, rather than a rumor's JSON. */
function wrapOfSealedText(plaintext: string, recipientPk: string): Promise<NostrEvent> {
  const senderSk = generateSecretKey();
  const seal = finalizeEvent(
    { kind: 13, content: nip44Encrypt(plaintext, getConversationKey(senderSk, recipientPk)), tags: [], created_at: Math.floor(Date.now() / 1000) },
    senderSk,
  );
  return wrapDmSeal(seal, recipientPk);
}

/** The sync trace's DM lines, read off the console. */
function traceLog() {
  localStorage.setItem("debugSync", "1");
  const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const messages = () =>
    spy.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes("%c dm — "))
      .map((line) => line.slice(line.indexOf(" — ") + 3));
  return { messages, rounds: () => messages().filter((message) => message.startsWith("history round:")) };
}

afterEach(() => {
  localStorage.removeItem("debugSync");
  vi.restoreAllMocks();
});

describe("the history walk's trace", () => {
  it("doesn't fail a round over wraps dated past what a Date holds, and traces that relay's seconds", async () => {
    const log = traceLog();
    const sk = generateSecretKey();
    // 9e12 s is past the 8.64e12 s a Date can hold.
    const relay = pagingRelay(series("f1", 6, 9_000_000_000_000), 3);
    const ctx = walkCtx({ relay: () => relay }, sk, ["wss://future.example"]);

    await expect(walkDm17History(ctx, new AbortController().signal)).resolves.toMatchObject({ progressed: true, more: true });
    expect((await readDm17Cursor(ctx.self))?.relayOldest?.["wss://future.example"]).toBe(8_999_999_999_999);
    expect(log.rounds()).toEqual([expect.stringContaining("; walk at future.example 8999999999999")]);
  });

  it("traces a seal that isn't JSON by its layer, never by what it decrypted to", async () => {
    const log = traceLog();
    const sk = generateSecretKey();
    const self = getPublicKey(sk);
    const relay = pagingRelay([
      await wrapOfSealedText("hey, meet me at the usual place at 9", self),
      await wrapOfSealedText("the vault code is 4471", self),
    ]);

    await walkDm17History(walkCtx({ relay: () => relay }, sk, ["wss://inbox.example"]), new AbortController().signal);
    expect(log.rounds()).toEqual([
      "history round: 2 wraps in 2 page(s), 0 already seen; opened 0 of 2 new (not opened: 2× seal not JSON); walk at inbox.example done",
    ]);
  });

  it("traces the round in which a relay's walk ends", async () => {
    const log = traceLog();
    const sk = generateSecretKey();
    // Two pages' worth: the first round reads both, the second finds the relay's end.
    const relay = pagingRelay(series("e4", 6, 1_000), 3);
    const ctx = walkCtx({ relay: () => relay }, sk, ["wss://end.example"]);
    const signal = new AbortController().signal;

    await walkDm17History(ctx, signal);
    await expect(walkDm17History(ctx, signal)).resolves.toMatchObject({ progressed: true, more: false });
    expect(log.rounds()).toEqual([
      expect.stringContaining("; walk at end.example 1970-01-01 00:16"),
      "history round: 0 wraps in 1 page(s), 0 already seen; opened 0 of 0 new; walk at end.example done",
    ]);
  });

  it("counts a wrap another relay's copy of was read as seen, not as opened", async () => {
    const log = traceLog();
    const sk = generateSecretKey();
    // The same three wraps on two relays, and none of them opens.
    const wraps = series("d6", 3, 1_000);
    const one = pagingRelay(wraps);
    const two = pagingRelay(wraps);
    const ctx = walkCtx({ relay: (url: string) => (url.includes("one") ? one : two) }, sk, ["wss://one.example", "wss://two.example"]);

    await expect(walkDm17History(ctx, new AbortController().signal)).resolves.toMatchObject({ progressed: true, mostlyUnopened: true });
    expect(log.rounds()).toEqual([expect.stringMatching(/^history round: 6 wraps in 4 page\(s\), 3 already seen; opened 0 of 3 new \(not opened: 3× /)]);
  });

  it("gives reasons only for wraps the round counted, and a torn-down page's as left for a later round", async () => {
    const log = traceLog();
    const sk = generateSecretKey();
    const controller = new AbortController();
    // The round is torn down while its first wave of opens is under way.
    const signer: Dm17Signer = {
      ...rawSigner(sk),
      nip44: {
        encrypt: async () => "",
        decrypt: async () => {
          controller.abort();
          throw new Error("invalid MAC");
        },
      },
    };
    const relay = pagingRelay(series("n2", 8, 1_000));

    await walkDm17History(walkCtx({ relay: () => relay }, sk, ["wss://torn.example"], signer), controller.signal);
    expect(log.rounds()).toEqual(["history round: 8 wraps in 1 page(s), 0 already seen; opened 0 of 8 new, 8 left for a later round"]);
  });
});

describe("the dm17hist: topic's trace", () => {
  const HOURLY = "history walk: mostly unopened, so the next round waits for the hourly pass";

  /** Run the topic for `sk` over `relays` until its round settles. */
  async function runTopic(sk: Uint8Array, pool: unknown, relays: string[], signer: Dm17Signer) {
    markBootPainted();
    const self = getPublicKey(sk);
    h.nostr = pool;
    h.user = { pubkey: self, signer, method: "nsec" };
    h.config.dmRelays = relays;
    const hook = renderHook(() => useDm17HistoryWalk());
    await vi.waitFor(() => expect(syncState(`dm17hist:${self}`).status).toBe("settled"), { timeout: 5_000 });
    return { topic: `dm17hist:${self}`, unmount: hook.unmount };
  }

  it("says the next round waits for the hourly pass when nothing will run it sooner", async () => {
    const log = traceLog();
    const sk = generateSecretKey();
    const junkUrl = normalizeRelayUrl("wss://junk.example")!;
    const relay = pagingRelay(series("h6", 30, 1_000), 3);

    const { topic, unmount } = await runTopic(sk, { relay: () => relay }, [junkUrl], rawSigner(sk));
    try {
      expect(log.messages()).toContain(HOURLY);
      expect(h.invalidated).not.toContain(topic);
    } finally {
      unmount();
    }
  });

  it("makes no such claim when a page still out runs the walk again as it lands", async () => {
    const log = traceLog();
    const sk = generateSecretKey();
    const junkUrl = normalizeRelayUrl("wss://junk.example")!;
    const slowUrl = normalizeRelayUrl("wss://slow.example")!;
    const junkRelay = pagingRelay(series("h7", 30, 1_000), 3);
    const slowWraps = pagingRelay(series("s7", 3, 5_000));
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    const slow = {
      query: async (filters: NostrFilter[]) => {
        await landed;
        return slowWraps.query(filters);
      },
    };
    const pool = { relay: (url: string) => (url === slowUrl ? slow : junkRelay) };
    const signer = rawSigner(sk);
    // An earlier round left the slow relay's page out and held, so the topic's round goes on
    // without it at once rather than after HISTORY_PAGE_WAIT_MS.
    await walkDm17History(walkCtx(pool, sk, [junkUrl, slowUrl], signer), new AbortController().signal, 50);

    const { topic, unmount } = await runTopic(sk, pool, [junkUrl, slowUrl], signer);
    try {
      // The earlier round's line, then the topic's.
      expect(log.rounds()).toEqual([expect.stringMatching(/opened 0 of 6 new/), expect.stringMatching(/opened 0 of 6 new/)]);
      expect(log.messages().filter((message) => message.includes("hourly"))).toEqual([]);
      land();
      await vi.waitFor(() => expect(h.invalidated).toContain(topic));
    } finally {
      unmount();
    }
  });
});
