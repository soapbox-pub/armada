import { useSyncExternalStore } from "react";

/**
 * Per-account proof that this device has read the account's settings documents
 * from every account relay (a read each one answered), so a document absent from
 * the store is absent from the account, not merely not read yet. Without it, a
 * settings document is published only once this device has applied the
 * account's own copy (`useConfigDocSync`, `ReadStateProvider`): a fresh device's
 * defaults, published before its reads land, replace the account's copy everywhere.
 *
 * Persisted per account; logout's purge removes it with the rest of localStorage.
 */
const SETTINGS_READ_COMPLETE_PREFIX = "armada:settings-read-complete:v1:";

const completeAccounts = new Set<string>();
const listeners = new Set<() => void>();

function storageKey(pubkey: string): string {
  return `${SETTINGS_READ_COMPLETE_PREFIX}${pubkey}`;
}

/** Whether this device has read the account's settings from every account relay. */
export function settingsReadComplete(pubkey: string | undefined): boolean {
  if (!pubkey) return false;
  if (completeAccounts.has(pubkey)) return true;
  try {
    if (localStorage.getItem(storageKey(pubkey)) !== "1") return false;
    completeAccounts.add(pubkey);
    return true;
  } catch {
    return false;
  }
}

/** Record the proof for one account: a complete read, or a key generated here (it has no documents). */
export function markSettingsReadComplete(pubkey: string | undefined): void {
  if (!pubkey || completeAccounts.has(pubkey)) return;
  completeAccounts.add(pubkey);
  try {
    localStorage.setItem(storageKey(pubkey), "1");
  } catch {
    // The in-memory proof still covers this session.
  }
  for (const listener of [...listeners]) listener();
}

/** React view of {@link settingsReadComplete}. */
export function useSettingsReadComplete(pubkey: string | undefined): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => settingsReadComplete(pubkey),
    () => false,
  );
}

export function _resetSettingsReadAuthorityForTests(): void {
  completeAccounts.clear();
  listeners.clear();
}
