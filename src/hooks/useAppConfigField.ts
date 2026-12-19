import { use, useContext } from "react";

import { AppConfigGetterContext, AppConfigUpdateContext, RowConfigContext, type RowConfig, type RowConfigKey } from "@/contexts/AppConfigStore";
import { AppContext, type AppConfig } from "@/contexts/AppContext";

/**
 * One AppConfig field from {@link RowConfigContext}, which re-renders its readers only
 * when one of the row fields changes. For anything rendered per row or per avatar,
 * where `useAppContext()` would re-render it on every config write; a new field goes
 * into `ROW_CONFIG_KEYS`. Undefined with no provider at all; with only a hand-built
 * `AppContext.Provider` (tests), that context is read instead.
 */
export function useAppConfigField<K extends RowConfigKey>(key: K): RowConfig[K] | undefined {
  const row = useContext(RowConfigContext);
  // `use` may be conditional; whether the provider exists never changes for a mounted component.
  const bare = row ? undefined : use(AppContext)?.config;
  return (row ?? bare)?.[key];
}

/** The config updater; reading it doesn't subscribe to the config. */
export function useAppConfigUpdate(): ((updater: (current: AppConfig) => AppConfig) => void) | undefined {
  const update = useContext(AppConfigUpdateContext);
  const bare = update ? undefined : use(AppContext)?.updateConfig;
  return update ?? bare;
}

/**
 * A function returning the current config, for reading inside callbacks without
 * re-rendering on config writes. Outside an AppProvider (tests), the hand-built
 * context's config, or `undefined`.
 */
export function useAppConfigGetter(): () => AppConfig | undefined {
  const get = useContext(AppConfigGetterContext);
  const bare = get ? undefined : use(AppContext)?.config;
  return get ?? (() => bare);
}
