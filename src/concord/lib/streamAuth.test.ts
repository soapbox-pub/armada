import { verifyEvent } from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools/pure";
import { afterEach, describe, expect, it, vi } from "vitest";

import { controlGroupKey, random32, type StreamKeyView } from "@/concord/lib/derive";
import {
  _resetStreamAuthRegistry,
  authorGateVersion,
  authorsReadableOn,
  claimStreamAuths,
  noteAuthRefusal,
  isStreamPubkey,
  noteAuthResult,
  noteRelayChallenged,
  noteStreamAuthSent,
  onStreamAuthStale,
  onStreamKeysAdded,
  registerStreamKeys,
  resetRelayAuth,
  signStreamAuths,
  signStreamAuthsChunked,
  streamAuthsSettled,
  streamPubkeys,
  streamPubkeysForRelay,
  unackedStreamPubkeys,
} from "@/concord/lib/streamAuth";

const RELAY = "wss://relay.example.com";

function makeKey() {
  return controlGroupKey(random32(), random32(), 0n);
}

describe("streamAuth registry", () => {
  afterEach(() => _resetStreamAuthRegistry());

  it("registers keys idempotently and reports only new additions", () => {
    const a = makeKey();
    const b = makeKey();
    expect(registerStreamKeys([a, b])).toEqual([a.pk, b.pk]);
    // Re-registering the same keys adds nothing.
    expect(registerStreamKeys([a, b])).toEqual([]);
    // A mixed batch reports only the genuinely-new one.
    const c = makeKey();
    expect(registerStreamKeys([a, c])).toEqual([c.pk]);
    expect(new Set(streamPubkeys())).toEqual(new Set([a.pk, b.pk, c.pk]));
    expect(isStreamPubkey(a.pk)).toBe(true);
    expect(isStreamPubkey("f".repeat(64))).toBe(false);
  });

  it("notifies listeners with the newly-added pubkeys", () => {
    const seen: string[][] = [];
    const off = onStreamKeysAdded((added) => seen.push(added));
    const a = makeKey();
    registerStreamKeys([a]);
    registerStreamKeys([a]); // no-op, no notification
    off();
    registerStreamKeys([makeKey()]); // after unsubscribe, not seen
    expect(seen).toEqual([[a.pk]]);
  });

  it("signs a valid, verifiable kind-22242 AUTH per registered key", () => {
    const a = makeKey();
    const b = makeKey();
    registerStreamKeys([a, b]);

    const events = signStreamAuths("challenge-xyz", RELAY);
    expect(events).toHaveLength(2);
    for (const ev of events) {
      expect(ev.kind).toBe(22242);
      expect(verifyEvent(ev)).toBe(true);
      expect(ev.tags).toContainEqual(["relay", RELAY]);
      expect(ev.tags).toContainEqual(["challenge", "challenge-xyz"]);
    }
    // Signed by exactly the registered stream keys.
    expect(new Set(events.map((e) => e.pubkey))).toEqual(new Set([a.pk, b.pk]));
  });

  it("signs only the requested subset when given explicit pubkeys", () => {
    const a = makeKey();
    const b = makeKey();
    registerStreamKeys([a, b]);
    const events = signStreamAuths("c", RELAY, [a.pk]);
    expect(events.map((e) => e.pubkey)).toEqual([a.pk]);
  });

  it("scopes keys to their community's relays; unscoped keys sign everywhere", () => {
    const scoped = makeKey();
    const other = makeKey();
    const unscoped = makeKey();
    registerStreamKeys([scoped], [RELAY]);
    registerStreamKeys([other], ["wss://elsewhere.example.com"]);
    registerStreamKeys([unscoped]); // no relays: safe fallback, signs on all

    expect(new Set(streamPubkeysForRelay(RELAY))).toEqual(new Set([scoped.pk, unscoped.pk]));
    // Default signing (no explicit subset) follows the relay scope.
    const events = signStreamAuths("ch", RELAY);
    expect(new Set(events.map((e) => e.pubkey))).toEqual(new Set([scoped.pk, unscoped.pk]));
    // The other relay gets ITS key plus the unscoped one, never `scoped`.
    const elsewhere = signStreamAuths("ch", "wss://elsewhere.example.com");
    expect(new Set(elsewhere.map((e) => e.pubkey))).toEqual(new Set([other.pk, unscoped.pk]));
  });

  it("relay scoping normalizes URLs (trailing slash, bare host)", () => {
    const a = makeKey();
    registerStreamKeys([a], ["wss://relay.example.com/"]);
    expect(streamPubkeysForRelay("wss://relay.example.com")).toEqual([a.pk]);
    expect(streamPubkeysForRelay("relay.example.com")).toEqual([a.pk]);
    expect(streamPubkeysForRelay("wss://unrelated.example.com")).toEqual([]);
  });

  it("scopes only widen: re-registration adds relays, never removes them", () => {
    const a = makeKey();
    registerStreamKeys([a], ["wss://one.example.com"]);
    // A second community sharing the key on another relay widens the scope…
    expect(registerStreamKeys([a], ["wss://two.example.com"])).toEqual([a.pk]);
    // …and re-registering with a subset does NOT narrow it back.
    expect(registerStreamKeys([a], ["wss://one.example.com"])).toEqual([]);
    expect(streamPubkeysForRelay("wss://one.example.com")).toEqual([a.pk]);
    expect(streamPubkeysForRelay("wss://two.example.com")).toEqual([a.pk]);
    // Unscoped registration widens to everywhere; scoped never narrows it.
    registerStreamKeys([a]);
    registerStreamKeys([a], ["wss://one.example.com"]);
    expect(streamPubkeysForRelay("wss://anywhere.example.com")).toEqual([a.pk]);
  });

  it("an empty relay list falls back to unscoped, never scope-to-nowhere", () => {
    const a = makeKey();
    registerStreamKeys([a], []);
    expect(streamPubkeysForRelay(RELAY)).toEqual([a.pk]);
  });

  it("notifies listeners on scope widening (a challenged socket may need re-auth)", () => {
    const seen: string[][] = [];
    const a = makeKey();
    registerStreamKeys([a], ["wss://one.example.com"]);
    const off = onStreamKeysAdded((added) => seen.push(added));
    registerStreamKeys([a], ["wss://one.example.com"]); // identical: silent
    registerStreamKeys([a], ["wss://two.example.com"]); // widened: notify
    off();
    expect(seen).toEqual([[a.pk]]);
  });

  // ── Off-thread signing ─────────────────────────────────────────────────────
  //
  // `signStreamAuthsChunked` hashes the ids here and signs through the EC
  // worker pool (verifyPool.ts). There is no `Worker` in this environment, so
  // the pool's INLINE path runs — on this thread, precisely when blocking
  // matters — and these tests pin what that path must do: produce the same
  // valid events `signStreamAuths` would, and cede the thread while doing it.
  // (The pool's worker dispatch and failure contract are pinned in
  // verifyPool.test.ts, with a stubbed Worker.)

  it("signStreamAuthsChunked signs every scoped key with a valid AUTH and yields to the event loop while doing so", async () => {
    // 40 keys is ~160ms of EC work on desktop. A macrotask queued at the start
    // must run before the drain finishes: the inline path is time-sliced
    // (~5ms per run), not one uninterruptible block — the old fixed chunk of 16
    // signs ran ~64ms straight, several hundred ms on a phone.
    const keys = Array.from({ length: 40 }, () => makeKey());
    registerStreamKeys(keys, [RELAY]);

    let interleaved = false;
    let done = false;
    setTimeout(() => {
      interleaved = !done;
    }, 0);

    const events: NostrEvent[] = [];
    for await (const chunk of signStreamAuthsChunked("ch", RELAY)) {
      events.push(...chunk);
    }
    done = true;

    expect(events).toHaveLength(40);
    expect(new Set(events.map((e) => e.pubkey))).toEqual(new Set(keys.map((k) => k.pk)));
    for (const ev of events) {
      expect(ev.kind).toBe(22242);
      expect(ev.tags).toContainEqual(["relay", RELAY]);
      expect(ev.tags).toContainEqual(["challenge", "ch"]);
      // A real BIP-340 signature over the real id, by the registered key.
      expect(verifyEvent(ev)).toBe(true);
    }
    expect(interleaved).toBe(true);
  });

  it("signStreamAuthsChunked honours an explicit subset and skips address-only keys", async () => {
    const a = makeKey();
    const b = makeKey();
    // A split control_pk held without its staff secret (CORD-02 §2).
    const addressOnly: StreamKeyView = { ...makeKey(), sk: undefined };
    registerStreamKeys([a, b, addressOnly], [RELAY]);

    const collect = async (gen: AsyncGenerator<NostrEvent[]>) => {
      const out: NostrEvent[] = [];
      for await (const chunk of gen) out.push(...chunk);
      return out;
    };

    const scoped = await collect(signStreamAuthsChunked("ch", RELAY));
    expect(new Set(scoped.map((e) => e.pubkey)), "no secret, no AUTH").toEqual(new Set([a.pk, b.pk]));

    const subset = await collect(signStreamAuthsChunked("ch", RELAY, [a.pk, addressOnly.pk]));
    expect(subset.map((e) => e.pubkey)).toEqual([a.pk]);
  });

  it("signStreamAuthsChunked yields per pool round, so a large registry authenticates progressively", async () => {
    const keys = Array.from({ length: 70 }, () => makeKey());
    registerStreamKeys(keys, [RELAY]);

    const chunkSizes: number[] = [];
    for await (const chunk of signStreamAuthsChunked("ch", RELAY)) {
      chunkSizes.push(chunk.length);
    }

    // Each round's events are sent as soon as it returns — the relay acks the
    // first 64 keys while the rest are still being signed.
    expect(chunkSizes).toEqual([64, 6]);
  });
});

describe("streamAuth per-relay ack state", () => {
  afterEach(() => _resetStreamAuthRegistry());

  it("an unchallenged relay is always settled (nothing to wait for)", () => {
    const a = makeKey();
    registerStreamKeys([a], [RELAY]);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
  });

  it("a challenged relay settles per-pubkey as the relay acks each AUTH", () => {
    const a = makeKey();
    const b = makeKey();
    registerStreamKeys([a, b], [RELAY]);
    noteRelayChallenged(RELAY);
    expect(streamAuthsSettled(RELAY, [a.pk, b.pk])).toBe(false);

    noteStreamAuthSent(RELAY, "ev-a", a.pk);
    noteStreamAuthSent(RELAY, "ev-b", b.pk);
    noteAuthResult(RELAY, "ev-a", true);
    expect(streamAuthsSettled(RELAY, [a.pk]), "acked key is settled").toBe(true);
    expect(streamAuthsSettled(RELAY, [a.pk, b.pk]), "unacked key still holds").toBe(false);

    noteAuthResult(RELAY, "ev-b", true);
    expect(streamAuthsSettled(RELAY, [a.pk, b.pk])).toBe(true);
  });

  it("unknown OK ids are ignored, and a refused AUTH settles: waiting on it can only stall a read", () => {
    const a = makeKey();
    const b = makeKey();
    registerStreamKeys([a, b], [RELAY]);
    noteRelayChallenged(RELAY);
    noteStreamAuthSent(RELAY, "ev-a", a.pk);
    noteStreamAuthSent(RELAY, "ev-b", b.pk);
    noteAuthResult(RELAY, "unrelated-publish-ok", true); // e.g. an EVENT's OK
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(false);
    noteAuthResult(RELAY, "ev-a", false);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
    // A rate-limited refusal is re-sent, so it still waits.
    noteAuthResult(RELAY, "ev-b", false, "rate-limited: slow down");
    expect(streamAuthsSettled(RELAY, [a.pk, b.pk])).toBe(false);
  });

  it("resetRelayAuth clears the live-socket session (reconnect = fresh unauthenticated socket)", () => {
    const a = makeKey();
    registerStreamKeys([a], [RELAY]);
    noteRelayChallenged(RELAY);
    noteStreamAuthSent(RELAY, "ev-a", a.pk);
    noteAuthResult(RELAY, "ev-a", true);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);

    resetRelayAuth(RELAY);
    // Unchallenged again — settled until the new socket's challenge arrives…
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
    // …after which the old acks must NOT count.
    noteRelayChallenged(RELAY);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(false);
  });

  it("a refused key leaves the re-auth set; a rate-limited one stays in it", () => {
    const a = makeKey();
    const b = makeKey();
    registerStreamKeys([a, b], [RELAY]);
    noteRelayChallenged(RELAY, "nonce");
    noteStreamAuthSent(RELAY, "ev-a", a.pk);
    noteStreamAuthSent(RELAY, "ev-b", b.pk);
    noteAuthResult(RELAY, "ev-a", false, "error: relay needs serviceUrl to be configured");
    noteAuthResult(RELAY, "ev-b", false, "rate-limited: slow down");
    expect(unackedStreamPubkeys(RELAY)).toEqual([b.pk]);
    expect(claimStreamAuths(RELAY)).toEqual([b.pk]);
  });

  it("claims each key once per challenge, so repeated callbacks sign nothing new", () => {
    const a = makeKey();
    const b = makeKey();
    registerStreamKeys([a, b], [RELAY]);
    noteRelayChallenged(RELAY, "nonce");
    expect(claimStreamAuths(RELAY).sort()).toEqual([a.pk, b.pk].sort());
    // A second walled sub re-invokes the callback before the first batch is signed.
    expect(claimStreamAuths(RELAY)).toEqual([]);
    noteStreamAuthSent(RELAY, "ev-a", a.pk);
    noteAuthResult(RELAY, "ev-a", true);
    noteStreamAuthSent(RELAY, "ev-b", b.pk);
    noteRelayChallenged(RELAY, "nonce");
    expect(claimStreamAuths(RELAY), "acked and pending keys are not re-claimed").toEqual([]);
    const c = makeKey();
    registerStreamKeys([c], [RELAY]);
    expect(claimStreamAuths(RELAY, [a.pk, c.pk]), "only the late key").toEqual([c.pk]);
  });

  it("a new nonce voids pending AUTHs and refusals but keeps acks", () => {
    const a = makeKey();
    const b = makeKey();
    const c = makeKey();
    registerStreamKeys([a, b, c], [RELAY]);
    noteRelayChallenged(RELAY, "first");
    noteStreamAuthSent(RELAY, "ev-a", a.pk);
    noteStreamAuthSent(RELAY, "ev-b", b.pk);
    noteStreamAuthSent(RELAY, "ev-c", c.pk);
    noteAuthResult(RELAY, "ev-a", true);
    noteAuthResult(RELAY, "ev-b", false, "invalid: bad challenge");
    noteRelayChallenged(RELAY, "second");
    expect(claimStreamAuths(RELAY).sort()).toEqual([b.pk, c.pk].sort());
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
  });

  it("a relay that refuses every stream AUTH gets one probe per reconnect, not the key set", () => {
    const keys = [makeKey(), makeKey(), makeKey(), makeKey(), makeKey()];
    registerStreamKeys(keys, [RELAY]);
    noteRelayChallenged(RELAY, "first");
    const claimed = claimStreamAuths(RELAY);
    expect(claimed).toHaveLength(5);
    claimed.forEach((pk, i) => noteStreamAuthSent(RELAY, `ev-${i}`, pk));
    claimed.forEach((_, i) => noteAuthResult(RELAY, `ev-${i}`, false, "error: relay needs serviceUrl to be configured"));

    // A reconnect renews the challenge; only one probe key is signed.
    resetRelayAuth(RELAY);
    noteRelayChallenged(RELAY, "second");
    const probe = claimStreamAuths(RELAY);
    expect(probe).toHaveLength(1);
    expect(claimStreamAuths(RELAY), "no second probe on the same challenge").toEqual([]);
    expect(unackedStreamPubkeys(RELAY), "no stale-wave re-sends").toEqual([]);
    expect(streamAuthsSettled(RELAY, keys.map((k) => k.pk)), "sweeps don't wait on it").toBe(true);

    // The probe is accepted: the relay is back to the full key set.
    noteStreamAuthSent(RELAY, "ev-probe", probe[0]);
    noteAuthResult(RELAY, "ev-probe", true);
    expect(claimStreamAuths(RELAY)).toHaveLength(4);
  });

  it("a couple of refused keys beside nothing acked yet do not mark the relay", () => {
    const keys = [makeKey(), makeKey(), makeKey()];
    registerStreamKeys(keys, [RELAY]);
    noteRelayChallenged(RELAY, "first");
    noteStreamAuthSent(RELAY, "ev-a", keys[0].pk);
    noteStreamAuthSent(RELAY, "ev-b", keys[1].pk);
    noteAuthResult(RELAY, "ev-a", false, "invalid: bad key");
    noteAuthResult(RELAY, "ev-b", false, "invalid: bad key");
    resetRelayAuth(RELAY);
    noteRelayChallenged(RELAY, "second");
    expect(claimStreamAuths(RELAY)).toHaveLength(3);
  });

  it("ack state normalizes relay URLs", () => {
    const a = makeKey();
    registerStreamKeys([a], [RELAY]);
    noteRelayChallenged("wss://relay.example.com/");
    noteStreamAuthSent("relay.example.com", "ev-a", a.pk);
    noteAuthResult(`${RELAY}/`, "ev-a", true);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
  });
});

describe("streamAuth self-heal (never wedge until a restart)", () => {
  afterEach(() => {
    _resetStreamAuthRegistry();
    vi.useRealTimers();
  });

  it("a challenged-but-unacked relay self-heals past the stale window: reports settled AND fires a re-auth", () => {
    vi.useFakeTimers();
    const a = makeKey();
    registerStreamKeys([a], [RELAY]);
    noteRelayChallenged(RELAY);

    const reauthed: string[] = [];
    const off = onStreamAuthStale((url) => reauthed.push(url));

    // Inside the fresh-challenge window: still unsettled (a slow live ack wins).
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(false);
    expect(reauthed).toEqual([]);

    // Past the stale window: an AUTH frame or its OK was lost. Stop blocking
    // sweeps forever (the old restart-only wedge) and trigger a re-auth.
    vi.advanceTimersByTime(13_000);
    expect(streamAuthsSettled(RELAY, [a.pk]), "stale relay must stop reporting unsettled").toBe(true);
    expect(reauthed, "a re-auth must be fired for the stale relay").toEqual([RELAY]);

    off();
  });

  it("a re-auth that lands (OK acks arrive) settles cleanly without further re-auth storms", () => {
    vi.useFakeTimers();
    const a = makeKey();
    registerStreamKeys([a], [RELAY]);
    noteRelayChallenged(RELAY);

    let reauthCount = 0;
    const off = onStreamAuthStale(() => reauthCount++);

    vi.advanceTimersByTime(13_000);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true); // heals, fires re-auth #1
    expect(reauthCount).toBe(1);

    // The re-auth's AUTH lands and the relay acks it.
    noteStreamAuthSent(RELAY, "ev-a2", a.pk);
    noteAuthResult(RELAY, "ev-a2", true);

    // Now genuinely settled — no more re-auths regardless of how much time passes.
    vi.advanceTimersByTime(60_000);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
    expect(reauthCount, "an acked relay must not keep firing re-auths").toBe(1);

    off();
  });

  it("a relay still answering a large AUTH batch is slow, not stale: no wave while OKs arrive", () => {
    vi.useFakeTimers();
    const keys = Array.from({ length: 30 }, makeKey);
    registerStreamKeys(keys, [RELAY]);
    noteRelayChallenged(RELAY, "nonce");
    keys.forEach((k, i) => noteStreamAuthSent(RELAY, `ev-${i}`, k.pk));
    let reauthCount = 0;
    const off = onStreamAuthStale(() => reauthCount++);

    // One OK every 5s: the batch takes 150s, far past the 12s window.
    for (let i = 0; i < keys.length - 1; i++) {
      vi.advanceTimersByTime(5_000);
      noteAuthResult(RELAY, `ev-${i}`, true);
      expect(streamAuthsSettled(RELAY, keys.map((k) => k.pk))).toBe(false);
    }
    expect(reauthCount, "answers kept coming, so nothing was re-sent").toBe(0);

    // The last answer never comes: 12s of silence is a loss, healed once.
    vi.advanceTimersByTime(13_000);
    expect(streamAuthsSettled(RELAY, keys.map((k) => k.pk))).toBe(true);
    expect(reauthCount).toBe(1);
    off();
  });

  it("re-arms a doubling window so a stale relay fires ONE re-auth per window, not a storm", () => {
    vi.useFakeTimers();
    const a = makeKey();
    registerStreamKeys([a], [RELAY]);
    noteRelayChallenged(RELAY);

    let reauthCount = 0;
    const off = onStreamAuthStale(() => reauthCount++);

    vi.advanceTimersByTime(13_000);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true); // heals, fires re-auth #1
    expect(reauthCount).toBe(1);

    // Immediately re-checking (the sweep polls every ~50ms) must NOT re-fire —
    // the window was re-armed, so the gate goes back to WAITING for the
    // re-auth's ack (returns false) rather than firing another re-auth.
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(false);
    expect(reauthCount).toBe(1);

    // The next window is twice as long: a relay answering nothing isn't re-sent
    // every key every 12s.
    vi.advanceTimersByTime(13_000);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(false);
    vi.advanceTimersByTime(12_000);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
    expect(reauthCount).toBe(2);
    vi.advanceTimersByTime(47_000);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(streamAuthsSettled(RELAY, [a.pk])).toBe(true);
    expect(reauthCount).toBe(3);

    off();
  });
});

describe("relays gating reads by author", () => {
  afterEach(() => _resetStreamAuthRegistry());

  it("leave out of a REQ only the stream addresses this device can't AUTH as, once a relay refused one", () => {
    const held = makeKey();
    const addressOnly = makeKey();
    registerStreamKeys([held, { pk: addressOnly.pk, convKey: addressOnly.convKey }], [RELAY]);
    const unknown = "ab".repeat(32);
    const authors = [held.pk, addressOnly.pk, unknown];
    // Until a relay says so, nothing is narrowed.
    expect(authorsReadableOn(RELAY, authors)).toEqual(authors);
    const before = authorGateVersion();
    noteAuthRefusal(RELAY, "auth-required: all authors or all #p tags must be authenticated");
    expect(authorGateVersion()).toBe(before + 1);
    expect(authorsReadableOn(RELAY, authors)).toEqual([held.pk, unknown]);
    expect(authorsReadableOn("wss://other.example.com", authors)).toEqual(authors);
  });

  it("isn't triggered by an auth-required refusal that names no authors", () => {
    const addressOnly = makeKey();
    registerStreamKeys([{ pk: addressOnly.pk, convKey: addressOnly.convKey }], [RELAY]);
    noteAuthRefusal(RELAY, "auth-required: please authenticate");
    noteAuthRefusal(RELAY, "rate-limited: all authors slow down");
    expect(authorsReadableOn(RELAY, [addressOnly.pk])).toEqual([addressOnly.pk]);
  });
});
