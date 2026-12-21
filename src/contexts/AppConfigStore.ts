import { createContext } from "react";

import type { AppConfig } from "@/contexts/AppContext";

/**
 * The AppConfig fields read by components mounted per row or per avatar. The
 * AppContext value changes on every config write, which re-rendered every message
 * row and avatar for a collapsed category or a pane resize; this context's value
 * changes only when one of these fields does. A plain context rather than a store:
 * a subscription per field per row made mounting a timeline measurably slower.
 */
export const ROW_CONFIG_KEYS = [
  "absoluteTimestamps",
  "androidBackLeavesApp",
  "blossomServerMetadata",
  "doubleTapToEdit",
  "floatingDates",
  "foldSimilarMessages",
  "hideSilencedPosts",
  "mediaProxies",
  "messageHoverActions",
  "mutedWords",
  "replyGestures",
  "sendOnEnter",
  "showStaffBadges",
  "spamExemptBridged",
  "spamSensitivity",
  "stripTrackingParams",
  "zapsEnabled",
] as const satisfies ReadonlyArray<keyof AppConfig>;

export type RowConfigKey = (typeof ROW_CONFIG_KEYS)[number];
export type RowConfig = Pick<AppConfig, RowConfigKey>;

/** `prev` when every row field is unchanged in `config`, else a fresh pick of them. */
export function pickRowConfig(config: AppConfig, prev: RowConfig | undefined): RowConfig {
  if (prev && ROW_CONFIG_KEYS.every((key) => prev[key] === config[key])) return prev;
  const out = {} as Record<RowConfigKey, unknown>;
  for (const key of ROW_CONFIG_KEYS) out[key] = config[key];
  return out as RowConfig;
}

/** Null outside an AppProvider (bare test mounts, hand-built `AppContext.Provider`s). */
export const RowConfigContext = createContext<RowConfig | null>(null);

/**
 * Reads the committed config at call time, reference-stable: for code that needs the
 * config only inside a callback (a mutation choosing its relays), so rendering doesn't
 * subscribe it to every config write.
 */
export const AppConfigGetterContext = createContext<(() => AppConfig) | null>(null);

/** The config updater, reference-stable, so calling it doesn't subscribe to the config. */
export const AppConfigUpdateContext = createContext<((updater: (current: AppConfig) => AppConfig) => void) | null>(null);
