/**
 * Each Concord channel's last unread scan (newest countable message and newest
 * mention, unix seconds), kept per account in localStorage so a launch badges the
 * rail and sidebar before the community's rumors are read, which waits for the
 * boot gate. Read state is applied on top live, so a mark-read still clears it.
 * Synchronous on purpose: on Android KV would cross the bridge per render.
 */

/** `[latest, latestMention]`, as `scanChannel` returns them. */
export type UnreadScanEntry = readonly [number, number];

/** Channels kept; past it the ones quiet longest go first. */
export const UNREAD_SNAPSHOT_MAX_CHANNELS = 2000;
const FLUSH_MS = 1000;

const storageKey = (self: string) => `armada:concord-unread:${self}`;

let held: { self: string; map: Record<string, UnreadScanEntry> } | undefined;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let pagehideArmed = false;

function isEntry(value: unknown): value is UnreadScanEntry {
  return Array.isArray(value) && value.length === 2
    && typeof value[0] === "number" && typeof value[1] === "number"
    && Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

function load(self: string): Record<string, UnreadScanEntry> {
  if (held?.self === self) return held.map;
  if (held) flush();
  const map: Record<string, UnreadScanEntry> = {};
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(storageKey(self));
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (isEntry(value)) map[id] = value;
      }
    }
  } catch { /* unreadable: start empty */ }
  held = { self, map };
  return map;
}

function flush(): void {
  if (flushTimer !== undefined) clearTimeout(flushTimer);
  flushTimer = undefined;
  if (!held) return;
  let entries = Object.entries(held.map);
  if (entries.length > UNREAD_SNAPSHOT_MAX_CHANNELS) {
    entries = entries.sort((a, b) => b[1][0] - a[1][0]).slice(0, UNREAD_SNAPSHOT_MAX_CHANNELS);
    held.map = Object.fromEntries(entries);
  }
  try {
    localStorage.setItem(storageKey(held.self), JSON.stringify(held.map));
  } catch { /* quota or no storage: the live read still badges */ }
}

function scheduleFlush(): void {
  if (!pagehideArmed && typeof window !== "undefined") {
    pagehideArmed = true;
    window.addEventListener("pagehide", () => { if (flushTimer !== undefined) flush(); });
  }
  if (flushTimer === undefined) flushTimer = setTimeout(flush, FLUSH_MS);
}

/** The channel's last scan this account recorded, or undefined. */
export function recallUnreadScan(self: string, channelIdHex: string): UnreadScanEntry | undefined {
  return load(self)[channelIdHex];
}

/** Record a channel's scan; `latest` 0 (nothing countable) forgets it. Unchanged values write nothing. */
export function rememberUnreadScan(self: string, channelIdHex: string, latest: number, latestMention: number): void {
  const map = load(self);
  const old = map[channelIdHex];
  if (latest <= 0) {
    if (!old) return;
    delete map[channelIdHex];
  } else {
    if (old && old[0] === latest && old[1] === latestMention) return;
    map[channelIdHex] = [latest, latestMention];
  }
  scheduleFlush();
}

/** Drop the in-memory copy and any pending write (logout's purge clears the stored one). */
export function clearUnreadSnapshotMemory(): void {
  if (flushTimer !== undefined) clearTimeout(flushTimer);
  flushTimer = undefined;
  held = undefined;
}

/** Test seam: write what is pending now. */
export function _flushUnreadSnapshotForTests(): void {
  flush();
}
