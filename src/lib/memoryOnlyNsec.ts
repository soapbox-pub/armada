import { useSyncExternalStore } from "react";

/**
 * Device opt-in: keep nsec logins in memory only. The login list is still
 * persisted, minus every `nsec` entry, so a reload signs such an account out.
 * A per-device preference, not account data — it survives the logout purge.
 */
export const NSEC_MEMORY_ONLY_KEY = "armada:nsec-memory-only";

function read(): boolean {
  try {
    return localStorage.getItem(NSEC_MEMORY_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

let enabled = read();
const listeners = new Set<() => void>();

export function isNsecMemoryOnly(): boolean {
  return enabled;
}

export function setNsecMemoryOnly(on: boolean): void {
  if (on === enabled) return;
  enabled = on;
  try {
    if (on) localStorage.setItem(NSEC_MEMORY_ONLY_KEY, "1");
    else localStorage.removeItem(NSEC_MEMORY_ONLY_KEY);
  } catch {
    // Storage blocked: the choice still holds for this session.
  }
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNsecMemoryOnly(): boolean {
  return useSyncExternalStore(subscribe, isNsecMemoryOnly, isNsecMemoryOnly);
}

/**
 * What of a serialized login list may reach storage. `null` means nothing may:
 * every login was an nsec, so the key is deleted rather than written. A value
 * that isn't a login list passes through untouched.
 */
export function persistableLogins(value: string, memoryOnly = enabled): string | null {
  if (!memoryOnly) return value;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }
  if (!Array.isArray(parsed)) return value;
  const kept = parsed.filter(
    (login) => !(login && typeof login === "object" && (login as { type?: unknown }).type === "nsec"),
  );
  if (kept.length === parsed.length) return value;
  return kept.length === 0 ? null : JSON.stringify(kept);
}
