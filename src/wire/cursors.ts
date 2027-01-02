import { KvPrefixCache } from "@/lib/db/kvCache";
import { nowSecs } from "@/lib/relayClock";

/** Oldest a persisted cursor may reach (a month-off device resumes at a week). */
export const MAX_CURSOR_AGE_SECONDS = 7 * 24 * 60 * 60;

export const WIRE_CURSOR_PREFIX = "wire-cursor:";

/**
 * Resume cursors in KV, one per account and relay (never evicted). Per account: each
 * account's filters name its own rooms, so what one has read from a relay says nothing
 * of another's, and a shared cursor skipped all that reached an account while it was
 * signed out. Reads before `ready()` fall back to the fresh lookback.
 */
export const wireCursors = new KvPrefixCache<number>({ prefix: WIRE_CURSOR_PREFIX });

/** A cursor's id under {@link WIRE_CURSOR_PREFIX}. */
export function wireCursorId(pubkey: string, relay: string): string {
  return `${pubkey}:${relay}`;
}

export function readWireCursor(pubkey: string, relay: string): number | undefined {
  const n = wireCursors.get(wireCursorId(pubkey, relay));
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function writeWireCursor(pubkey: string, relay: string, createdAt: number): void {
  // Clamp to now: a future-stamped event would push `since > now` and make the
  // relay durably deaf.
  const next = Math.min(createdAt, nowSecs());
  const prev = readWireCursor(pubkey, relay) ?? 0;
  if (next > prev) wireCursors.set(wireCursorId(pubkey, relay), next);
}
