import type { ReadStateMap } from "@/contexts/ReadStateContext";
import { nowSecs } from "@/lib/relayClock";

/**
 * Past this much JSON the recent delta is folded into the base document. A
 * read republishes the delta, so this bounds what every other device downloads
 * per read; the base (the whole map, ~76 KB on a long-lived account) is then
 * rewritten only when the delta outgrows it.
 */
export const READ_STATE_ROLLOVER_BYTES = 8 * 1024;

/**
 * How far past now a read stamp may run. A stamp is the newest message's date, and one
 * dated by a fast clock would otherwise mark everything sent until then as read.
 */
export const READ_AHEAD_SECS = 60;

export function capReadStamp(ts: number, nowSecs: number): number {
  return Math.min(ts, nowSecs + READ_AHEAD_SECS);
}

/** Newest message date a read stamp can reach now (see {@link capReadStamp}). */
export function readCeiling(now: number = nowSecs()): number {
  return now + READ_AHEAD_SECS;
}

/**
 * Whether a message dated `at` is unread against `lastRead`. One dated past
 * {@link readCeiling} can't be marked read until its date comes, so it is
 * held until then rather than counted unread with nothing able to clear it.
 */
export function isUnreadAt(at: number, lastRead: number, now: number = nowSecs()): boolean {
  return at > lastRead && at <= readCeiling(now);
}

/** `map` with every stamp capped; `map` itself when none needed it. */
export function capReadStamps(map: ReadStateMap, nowSecs: number): ReadStateMap {
  const ceiling = nowSecs + READ_AHEAD_SECS;
  if (!Object.values(map).some((ts) => ts > ceiling)) return map;
  const out: ReadStateMap = {};
  for (const [key, ts] of Object.entries(map)) out[key] = Math.min(ts, ceiling);
  return out;
}

export type ReadStatePublish =
  | { kind: "none" }
  /** Publish `readState` as `read-state-recent`. */
  | { kind: "recent"; readState: ReadStateMap }
  /** Publish the whole local map as `read-state`, then an empty `read-state-recent`. */
  | { kind: "rollover" };

/** `a` and `b` merged, each key at its later stamp; `b`'s capped (see {@link capReadStamps}). */
export function mergeReadStates(a: ReadStateMap, b: ReadStateMap, nowSecs: number): ReadStateMap {
  const out: ReadStateMap = { ...a };
  for (const [key, ts] of Object.entries(capReadStamps(b, nowSecs))) {
    if (!out[key] || ts > out[key]) out[key] = ts;
  }
  return out;
}

/**
 * The map a read-state write publishes: the writer's, merged with every stored
 * copy of that document, each key at its later stamp. Both documents are
 * replaced whole, so a write from a device that hadn't absorbed another's reads
 * (a fresh login, a flush that beat its render) would otherwise drop them for
 * every device. A `read-state-recent` write passes the newest stored `base` and
 * keeps only what it doesn't cover, which is what lets the clear after a
 * rollover clear.
 */
export function readStateToPublish(
  own: ReadStateMap,
  stored: ReadStateMap[],
  nowSecs: number,
  base?: ReadStateMap,
): ReadStateMap {
  let merged = capReadStamps(own, nowSecs);
  for (const copy of stored) merged = mergeReadStates(merged, copy, nowSecs);
  return base ? readStateDelta(merged, base) : merged;
}

/** The entries of `local` newer than `base`'s. */
export function readStateDelta(local: ReadStateMap, base: ReadStateMap): ReadStateMap {
  const out: ReadStateMap = {};
  for (const [key, ts] of Object.entries(local)) {
    if (ts > (base[key] ?? 0)) out[key] = ts;
  }
  return out;
}

/**
 * What a flush of `local` must publish, given the newest `base` and `recent`
 * documents this device holds. Both documents merge max-per-key, so the delta
 * against `base` is self-contained: it replaces `recent` without losing an
 * entry another device put there, because `local` has already absorbed it (and
 * the write merges in whatever arrived since, `readStateToPublish`).
 */
export function planReadStatePublish(
  local: ReadStateMap,
  base: ReadStateMap,
  recent: ReadStateMap,
): ReadStatePublish {
  const delta = readStateDelta(local, base);
  const entries = Object.entries(delta);
  if (entries.length === 0) return { kind: "none" };
  if (entries.every(([key, ts]) => (recent[key] ?? 0) >= ts)) return { kind: "none" };
  if (JSON.stringify(delta).length > READ_STATE_ROLLOVER_BYTES) return { kind: "rollover" };
  return { kind: "recent", readState: delta };
}
