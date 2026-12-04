/**
 * Data saver (`AppConfig.dataSaver`, pushed here by `AppProvider`): while it is
 * saving, only what is on screen syncs — the sync scheduler holds every
 * background and prefetch topic (the whole-history walks) — and community media
 * waits for Load. Live subscriptions, the open conversation and notifications
 * are untouched.
 */
import { isMeteredNetwork, onMeteredNetworkChange } from "@/lib/meteredNetwork";

/** `metered`: only on mobile data (or the OS's own data saver); `always`: everywhere. */
export type DataSaverMode = "off" | "metered" | "always";

export const DATA_SAVER_MODES = ["off", "metered", "always"] as const satisfies readonly DataSaverMode[];

let mode: DataSaverMode = "off";
let saving = false;
// Bounded: one entry per mounted subscriber (the scheduler, media holds on screen).
const listeners = new Set<() => void>();
let unwatchNetwork: (() => void) | undefined;

function recompute(): void {
  const next = mode === "always" || (mode === "metered" && isMeteredNetwork());
  if (next === saving) return;
  saving = next;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // a listener must never break the others
    }
  }
}

export function setDataSaverMode(next: DataSaverMode): void {
  mode = next;
  if (mode === "metered") unwatchNetwork ??= onMeteredNetworkChange(recompute);
  else {
    unwatchNetwork?.();
    unwatchNetwork = undefined;
  }
  recompute();
}

/** Whether data saver is in effect right now. */
export function isDataSaving(): boolean {
  return saving;
}

/** Called when {@link isDataSaving} flips. Returns an unsubscribe. */
export function onDataSavingChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
