import { useContext, useSyncExternalStore } from "react";

import { VoiceActivityContext, VoiceActivityStoreContext, type VoiceActivityContextType } from "@/contexts/VoiceActivityContext";

/**
 * The active call's per-frame speaker / muted / raised-hand / roster sets.
 * Re-renders as fast as the room reports; use `useCall()` for anything else, and
 * {@link useVoiceActivityField} in anything rendered per row.
 */
export function useVoiceActivity() {
  const ctx = useContext(VoiceActivityContext);
  if (!ctx) {
    throw new Error("useVoiceActivity must be used within a CallProvider");
  }
  return ctx;
}

const subscribeNever = () => () => {};

/**
 * One of the sets, re-rendering only when it changes, and not subscribed at all while
 * `enabled` is false (undefined then): a channel row reads the call's sets only while
 * it is the call's row.
 */
export function useVoiceActivityField<K extends keyof VoiceActivityContextType>(
  key: K,
  enabled = true,
): VoiceActivityContextType[K] | undefined {
  const store = useContext(VoiceActivityStoreContext);
  if (!store) {
    throw new Error("useVoiceActivityField must be used within a CallProvider");
  }
  return useSyncExternalStore(
    enabled ? store.subscribe : subscribeNever,
    () => (enabled ? store.get()[key] : undefined),
  );
}
