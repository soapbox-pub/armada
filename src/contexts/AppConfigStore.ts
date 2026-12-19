import { createContext } from "react";

import type { AppConfig } from "@/contexts/AppContext";

/**
 * The AppProvider's config as a subscribable store, so a component can read one field
 * and re-render only when that field changes (`useAppConfigField`). The AppContext
 * value changes on every write, which re-rendered every message row and avatar for a
 * collapsed category or a pane resize.
 */
export interface AppConfigStore {
  get(): AppConfig;
  subscribe(listener: () => void): () => void;
  update(updater: (current: AppConfig) => AppConfig): void;
}

export interface WritableAppConfigStore extends AppConfigStore {
  /** Publish the committed config (from a layout effect, never during render). */
  set(config: AppConfig): void;
}

export function createAppConfigStore(
  initial: AppConfig,
  update: (updater: (current: AppConfig) => AppConfig) => void,
): WritableAppConfigStore {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update,
    set(config) {
      if (config === current) return;
      current = config;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Null outside an AppProvider (bare test mounts, hand-built `AppContext.Provider`s). */
export const AppConfigStoreContext = createContext<AppConfigStore | null>(null);
