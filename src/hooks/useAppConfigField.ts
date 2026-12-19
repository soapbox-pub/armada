import { use, useContext, useSyncExternalStore } from "react";

import { AppConfigStoreContext } from "@/contexts/AppConfigStore";
import { AppContext, type AppConfig } from "@/contexts/AppContext";

const subscribeNever = () => () => {};

/**
 * One AppConfig field, re-rendering only when it changes. For anything rendered per
 * row or per avatar, where `useAppContext()` would re-render it on every config write.
 * Undefined with no provider at all; with only a hand-built `AppContext.Provider`
 * (tests), that context is read instead.
 */
export function useAppConfigField<K extends keyof AppConfig>(key: K): AppConfig[K] | undefined {
  const store = useContext(AppConfigStoreContext);
  // `use` may be conditional; whether a store exists never changes for a mounted component.
  const bare = store ? undefined : use(AppContext)?.config;
  return useSyncExternalStore(
    store ? store.subscribe : subscribeNever,
    () => (store ? store.get() : bare)?.[key],
  );
}

/** The config updater, which never changes: reading it doesn't subscribe to the config. */
export function useAppConfigUpdate(): ((updater: (current: AppConfig) => AppConfig) => void) | undefined {
  const store = useContext(AppConfigStoreContext);
  const bare = store ? undefined : use(AppContext)?.updateConfig;
  return store ? store.update : bare;
}
