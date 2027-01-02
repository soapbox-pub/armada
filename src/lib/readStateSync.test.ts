import { describe, expect, it } from "vitest";

import type { ReadStateMap } from "@/contexts/ReadStateContext";
import {
  capReadStamp,
  capReadStamps,
  isUnreadAt,
  planReadStatePublish,
  READ_AHEAD_SECS,
  READ_STATE_ROLLOVER_BYTES,
  readStateDelta,
  readStateToPublish,
} from "@/lib/readStateSync";

describe("read-state publish plan", () => {
  it("the delta is only what the base doesn't already cover", () => {
    expect(readStateDelta({ a: 5, b: 3, c: 9 }, { a: 5, b: 4, c: 1 })).toEqual({ c: 9 });
  });

  it("a read publishes only the delta, not the whole map", () => {
    const base = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`c2:${i}`, 100]));
    const plan = planReadStatePublish({ ...base, "c2:7": 200 }, base, {});
    expect(plan).toEqual({ kind: "recent", readState: { "c2:7": 200 } });
  });

  it("keeps entries another device put in recent, since they are in the local map too", () => {
    const plan = planReadStatePublish({ a: 1, b: 7, c: 8 }, { a: 1 }, { b: 7 });
    expect(plan).toEqual({ kind: "recent", readState: { b: 7, c: 8 } });
  });

  it("publishes nothing when the documents already say everything", () => {
    expect(planReadStatePublish({ a: 1, b: 7 }, { a: 1 }, { b: 7 })).toEqual({ kind: "none" });
    expect(planReadStatePublish({ a: 1 }, { a: 3 }, {})).toEqual({ kind: "none" });
  });

  it("folds into the base once the delta outgrows the rollover size", () => {
    const local = Object.fromEntries(
      Array.from({ length: READ_STATE_ROLLOVER_BYTES / 20 }, (_, i) => [`c2t:${"f".repeat(12)}${i}`, 1_790_000_000]),
    );
    expect(planReadStatePublish(local, {}, {})).toEqual({ kind: "rollover" });
  });
});

describe("the map a read-state write publishes", () => {
  const now = 1_800_000_000;

  it("keeps another device's reads that the writer had not absorbed, each key at its later stamp", () => {
    // A fresh device's first read, written over a copy holding the account's reads.
    const stored: ReadStateMap[] = [{ "c2:room": 50, "c2:other": 70 }, { "c2:old": 10, "c2:room": 60 }];
    expect(readStateToPublish({ "c2:room": 100 }, stored, now))
      .toEqual({ "c2:room": 100, "c2:other": 70, "c2:old": 10 });
  });

  it("holds a stored stamp from a fast clock to a minute past now", () => {
    expect(readStateToPublish({}, [{ a: now + 1800 }], now)).toEqual({ a: now + READ_AHEAD_SECS });
  });

  it("a recent write keeps only what the base doesn't cover, so the clear after a rollover clears", () => {
    // The rollover folded the old delta into the base; its clear publishes {}.
    expect(readStateToPublish({}, [{ a: 7, b: 8 }], now, { a: 7, b: 8, c: 1 })).toEqual({});
    // An entry the base doesn't cover yet survives the clear.
    expect(readStateToPublish({}, [{ a: 7, b: 9 }], now, { a: 7, b: 8 })).toEqual({ b: 9 });
  });
});

describe("read stamps past now", () => {
  const now = 1_800_000_000;

  it("a stamp from a fast clock is held to a minute past now", () => {
    expect(capReadStamp(now + 1800, now)).toBe(now + READ_AHEAD_SECS);
    expect(capReadStamp(now - 5, now)).toBe(now - 5);
  });

  it("caps a stored or synced map, returning it untouched when nothing runs ahead", () => {
    const ok = { a: now, b: now - 10 };
    expect(capReadStamps(ok, now)).toBe(ok);
    expect(capReadStamps({ a: now + 1800, b: now - 10 }, now)).toEqual({ a: now + READ_AHEAD_SECS, b: now - 10 });
  });
});

describe("isUnreadAt", () => {
  const now = 1_800_000_000;

  it("is the message's date against the stamp", () => {
    expect(isUnreadAt(now - 10, now - 20, now)).toBe(true);
    expect(isUnreadAt(now - 20, now - 20, now)).toBe(false);
  });

  it("holds a message dated past where a stamp can reach, so reading it can clear it", () => {
    const at = now + 270 * 86_400;
    const lastRead = capReadStamp(at, now);
    expect(isUnreadAt(at, 0, now)).toBe(false);
    expect(isUnreadAt(at, lastRead, now)).toBe(false);
    // Counted once its date comes, and read by the next read then.
    expect(isUnreadAt(at, lastRead, at)).toBe(true);
    expect(isUnreadAt(at, capReadStamp(at, at), at)).toBe(false);
  });

  it("still counts one a little ahead, within the stamp's reach", () => {
    expect(isUnreadAt(now + READ_AHEAD_SECS, now - 5, now)).toBe(true);
    expect(isUnreadAt(now + READ_AHEAD_SECS, capReadStamp(now + READ_AHEAD_SECS, now), now)).toBe(false);
  });
});
