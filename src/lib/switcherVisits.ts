import { getActivePubkey } from "@/lib/activeAccount";

/**
 * When each server, channel and DM was last opened, per account and device, for
 * the quick switcher's recency bias. Keys are the switcher's own (a space's rail
 * key, a channel entry's key, a DM conversation key). Kept to the newest
 * {@link MAX_VISITS}, so it stays a few KB however long the app is used.
 */

const KEY_PREFIX = "armada:switcher-visits:";
const MAX_VISITS = 300;
/** A visit this soon after the last one to the same keys isn't written again. */
const REWRITE_AFTER_MS = 60_000;
const EMPTY: Readonly<Record<string, number>> = Object.freeze({});

let cached: { pubkey: string | null; value: Readonly<Record<string, number>> } | undefined;

function keyFor(pubkey: string | null): string {
  return `${KEY_PREFIX}${pubkey ?? ""}`;
}

/** Visit times (ms) for the active account. Stable between writes. */
export function getSwitcherVisits(): Readonly<Record<string, number>> {
  const pubkey = getActivePubkey();
  if (cached?.pubkey === pubkey) return cached.value;
  let value = EMPTY;
  try {
    const raw = localStorage.getItem(keyFor(pubkey));
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      value = Object.fromEntries(
        Object.entries(parsed).filter((e): e is [string, number] => typeof e[1] === "number"),
      );
    }
  } catch {
    // Unreadable reads as nothing visited.
  }
  cached = { pubkey, value };
  return value;
}

/** Record `keys` as opened at `at` (ms). */
export function recordSwitcherVisit(keys: readonly string[], at: number = Date.now()): void {
  if (keys.length === 0) return;
  const current = getSwitcherVisits();
  if (keys.every((k) => (current[k] ?? 0) > at - REWRITE_AFTER_MS)) return;
  let entries = Object.entries({ ...current, ...Object.fromEntries(keys.map((k) => [k, at])) });
  if (entries.length > MAX_VISITS) {
    entries = entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_VISITS);
  }
  const value = Object.fromEntries(entries);
  const pubkey = getActivePubkey();
  cached = { pubkey, value };
  try {
    localStorage.setItem(keyFor(pubkey), JSON.stringify(value));
  } catch {
    // Quota/private mode: remembered for this session only.
  }
}

/** Test seam. */
export function _resetSwitcherVisitsForTests(): void {
  cached = undefined;
}
