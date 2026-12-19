import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { AppConfigSchema } from "@/lib/schemas";
import { AppConfigGetterContext, AppConfigUpdateContext, pickRowConfig, RowConfigContext, type RowConfig } from "@/contexts/AppConfigStore";
import { AppContext, defaultConfig, type AppConfig } from "@/contexts/AppContext";
import {
  accountScopedKey,
  adoptLegacyConfig,
  getActivePubkey,
  subscribeActivePubkey,
} from "@/lib/activeAccount";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { withOwnSyncedSlices } from "@/lib/syncedConfig";
import { appThemeFont } from "@/lib/fontLoader";
import { parseProxyList } from "@/lib/mediaPolicy";
import { useMediaSrc } from "@/hooks/useMediaPolicy";
import { applyBlocklistSetting } from "@/lib/blocklistStore";
import { setClientTagEnabled } from "@/lib/clientTag";
import { setUltraShown } from "@/lib/ultra";
import { setPowDifficulty } from "@/lib/pow";
import { setDataSaverMode } from "@/lib/dataSaver";
import { setHapticIntensity } from "@/lib/haptics";
import { useThemePreview } from "@/lib/themePreview";
import { TextInkContext } from "@/contexts/TextInkContext";
import { inkOf } from "@/lib/textSpans/paint";
import { hslStringToHex, isDarkTheme } from "@/lib/colorUtils";
import { applyPaneWidth } from "@/lib/paneWidth";
import { isIosApp } from "@/lib/platform";
import { syncNativeStatusBar } from "@/lib/statusBar";
import { syncDesktopTitleBarColors } from "@/lib/desktop";
import {
  buildThemeCssFromCore,
  builtinThemes,
  DEFAULT_SURFACE_OPACITY,
  MIN_SURFACE_OPACITY,
  resolveTheme,
  resolveThemeColors,
  type CoreThemeColors,
  type ThemeFont,
} from "@/themes";

/** Validate each key individually so one corrupt field doesn't reset everything. */
function deserializeConfig(raw: string): AppConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultConfig;
  }
  if (!parsed || typeof parsed !== "object") return defaultConfig;

  const source = parsed as Record<string, unknown>;
  const result: Record<string, unknown> = { ...defaultConfig };

  for (const key of Object.keys(AppConfigSchema.shape) as Array<keyof typeof AppConfigSchema.shape>) {
    if (!(key in source)) continue;
    const fieldSchema = AppConfigSchema.shape[key];
    const outcome = fieldSchema.safeParse(source[key]);
    if (outcome.success && outcome.data !== undefined) {
      result[key] = outcome.data;
    }
  }

  return result as unknown as AppConfig;
}

const SCHEME_QUERY = "(prefers-color-scheme: dark)";

function subscribeSystemScheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia(SCHEME_QUERY);
  mq.addEventListener?.("change", onChange);
  return () => mq.removeEventListener?.("change", onChange);
}

function systemSchemeDark(): boolean {
  return typeof window === "undefined" || !window.matchMedia ? true : window.matchMedia(SCHEME_QUERY).matches;
}

function activeColors(config: AppConfig): CoreThemeColors {
  const resolved = resolveTheme(config.theme);
  if (resolved === "custom") {
    return config.customTheme?.colors ?? builtinThemes.dark;
  }
  return resolveThemeColors(resolved);
}

/**
 * Inject theme CSS variables and the `<html>` class before paint; re-runs on OS
 * scheme changes when theme is "system".
 */
function useApplyTheme(config: AppConfig) {
  useLayoutEffect(() => {
    const apply = () => {
      const resolved = resolveTheme(config.theme);
      const colors = activeColors(config);
      const css = buildThemeCssFromCore(colors);

      let el = document.getElementById("theme-vars") as HTMLStyleElement | null;
      if (!el) {
        el = document.createElement("style");
        el.id = "theme-vars";
        document.head.appendChild(el);
      }
      el.textContent = css;

      // "custom" themes pick the dark variant from background luminance.
      const root = document.documentElement;
      const isDark = resolved === "dark"
        || (resolved === "custom" && isDarkTheme(colors.background));
      root.classList.toggle("dark", isDark);
      root.classList.toggle("custom", resolved === "custom");

      // Every tag: index.html has one per OS colour scheme, and the browser paints an installed
      // app's title bar from whichever matches the OS, not the app's theme.
      const themeColor = hslStringToHex(colors.background);
      document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute("content", themeColor));

      // No-op on web.
      syncNativeStatusBar(colors.background);
      syncDesktopTitleBarColors(themeColor, hslStringToHex(colors.text));
    };

    apply();

    if (config.theme === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [config]);
}

interface AppProviderProps {
  storageKey: string;
  children: React.ReactNode;
}

export function AppProvider({ storageKey, children }: AppProviderProps) {
  // The config blob is PER ACCOUNT (it holds DM peer lists), and the key must be
  // picked on first render above `NostrLoginProvider`, so read the synchronous
  // marker (see `lib/activeAccount.ts`).
  const pubkey = useSyncExternalStore(subscribeActivePubkey, getActivePubkey);

  // Must run before the scoped key is read: hands the pre-scoping blob to the
  // first active account only.
  const scopedKey = useMemo(() => {
    if (pubkey) adoptLegacyConfig(storageKey, pubkey);
    return accountScopedKey(storageKey, pubkey);
  }, [storageKey, pubkey]);

  const [config, setConfig] = useLocalStorage<AppConfig>(scopedKey, defaultConfig, {
    serialize: JSON.stringify,
    deserialize: deserializeConfig,
    // Not another tab's synced slices, which would read here as an edit and be published.
    fromOtherTab: withOwnSyncedSlices,
  });

  // A theme preview paints over the user's own theme without touching the stored config.
  const preview = useThemePreview();
  const paintedConfig = useMemo<AppConfig>(
    () => (preview ? { ...config, theme: "custom", customTheme: preview.config } : config),
    [config, preview],
  );
  useApplyTheme(paintedConfig);

  // Coloured message text reads against the theme actually painted, following the OS
  // scheme while the theme is "system".
  useSyncExternalStore(subscribeSystemScheme, systemSchemeDark, () => true);
  const { background: inkBackground, text: inkText } = activeColors(paintedConfig);
  const ink = useMemo(() => inkOf({ background: inkBackground, text: inkText }), [inkBackground, inkText]);

  // A layout effect runs ahead of every passive one, where publishes start.
  useLayoutEffect(() => {
    setPowDifficulty(config.powDifficulty);
  }, [config.powDifficulty]);

  useLayoutEffect(() => {
    setClientTagEnabled(config.clientTag);
  }, [config.clientTag]);

  useLayoutEffect(() => {
    setUltraShown(config.showUltra);
  }, [config.showUltra]);

  useLayoutEffect(() => {
    setHapticIntensity(config.hapticIntensity);
  }, [config.hapticIntensity]);

  useLayoutEffect(() => {
    setDataSaverMode(config.dataSaver);
  }, [config.dataSaver]);

  // Ahead of the initial sync's blocklist read, like the ones above.
  useLayoutEffect(() => {
    applyBlocklistSetting(config.blocklistAuthors);
  }, [config.blocklistAuthors]);

  // public/theme.js handles the very first paint.
  useEffect(() => {
    document.documentElement.dataset.themeReady = "true";
  }, []);

  // Memoized: dozens of files (and NostrProvider) read this context.
  // `setConfig` is reference-stable.
  // Read-side only, so the stored choice survives for other platforms' builds.
  const value = useMemo(
    () => ({ config: isIosApp() && config.zapsEnabled ? { ...config, zapsEnabled: false } : config, updateConfig: setConfig }),
    [config, setConfig],
  );

  // What per-row readers (`useAppConfigField`) see: replaced only when a row field changes.
  const rowConfigRef = useRef<RowConfig | undefined>(undefined);
  const rowConfig = pickRowConfig(value.config, rowConfigRef.current);
  useLayoutEffect(() => {
    rowConfigRef.current = rowConfig;
  }, [rowConfig]);
  // Through a ref, so a re-scoped `setConfig` (account switch) is still the one called.
  const setConfigRef = useRef(setConfig);
  useLayoutEffect(() => {
    setConfigRef.current = setConfig;
  }, [setConfig]);
  const [update] = useState(() => (updater: (current: AppConfig) => AppConfig) => setConfigRef.current(updater));
  const configRef = useRef(value.config);
  useLayoutEffect(() => {
    configRef.current = value.config;
  }, [value.config]);
  const [getConfig] = useState(() => () => configRef.current);

  return (
    <AppContext.Provider value={value}>
      <AppConfigUpdateContext.Provider value={update}>
      <AppConfigGetterContext.Provider value={getConfig}>
        <RowConfigContext.Provider value={rowConfig}>
          <ThemeBackgroundSync config={paintedConfig} />
          <ThemeFontSync config={paintedConfig} />
          <PaneWidthSync config={config} />
          <TextInkContext.Provider value={ink}>{children}</TextInkContext.Provider>
        </RowConfigContext.Provider>
      </AppConfigGetterContext.Provider>
      </AppConfigUpdateContext.Provider>
    </AppContext.Provider>
  );
}

/** CSS `url()` value for a resolved src; quotes, backslashes and newlines can't break out of the string. */
function cssUrl(src: string): string {
  return `url("${src.replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`;
}

/**
 * Publish the active theme's background to CSS (`html.theme-bg` + `--theme-bg-*`,
 * consumed in index.css). Inside the provider so the image loads under the media policy.
 */
function ThemeBackgroundSync({ config }: { config: AppConfig }) {
  const background = resolveTheme(config.theme) === "custom" ? config.customTheme?.background : undefined;
  const src = useMediaSrc(background?.url);
  const tile = background?.mode === "tile";
  const surface = Math.min(1, Math.max(MIN_SURFACE_OPACITY, background?.surfaceOpacity ?? DEFAULT_SURFACE_OPACITY));

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!src) {
      root.classList.remove("theme-bg");
      return;
    }
    root.style.setProperty("--theme-bg-image", cssUrl(src));
    root.style.setProperty("--theme-bg-size", tile ? "auto" : "cover");
    root.style.setProperty("--theme-bg-repeat", tile ? "repeat" : "no-repeat");
    root.style.setProperty("--theme-bg-surface", String(surface));
    root.classList.add("theme-bg");
    return () => {
      root.classList.remove("theme-bg");
    };
  }, [src, tile, surface]);

  return null;
}

/** Publish the dragged desktop pane widths (see PaneResizeHandle) as CSS variables. */
function PaneWidthSync({ config }: { config: AppConfig }) {
  useLayoutEffect(() => applyPaneWidth("channel", config.channelListWidth), [config.channelListWidth]);
  useLayoutEffect(() => applyPaneWidth("member", config.memberListWidth), [config.memberListWidth]);
  return null;
}

/**
 * Publish the active theme's body font as `--theme-font` (read by Tailwind's
 * `font-sans`) and its name font as `--theme-name-font` (read by `font-name`).
 */
function ThemeFontSync({ config }: { config: AppConfig }) {
  const custom = resolveTheme(config.theme) === "custom" ? config.customTheme : undefined;
  // An adopted theme's uploaded font is someone else's URL; see appThemeFont.
  const own = !custom?.source;
  // The provider's own config, since this renders where useMediaPolicy can't read it yet.
  const proxy = parseProxyList((config.mediaProxies ?? []).join("\n"))[0] ?? "";

  useThemeFontProperty("--theme-font", custom?.font, own, proxy);
  useThemeFontProperty("--theme-name-font", custom?.titleFont, own, proxy);

  return null;
}

function useThemeFontProperty(property: string, font: ThemeFont | undefined, ownFont: boolean, proxy: string) {
  const family = font?.family;
  const url = font?.url;
  useLayoutEffect(() => {
    const value = appThemeFont(family ? { family, url } : undefined, { ownFont, policy: { proxy } });
    if (!value) return;
    const root = document.documentElement;
    root.style.setProperty(property, value);
    return () => {
      root.style.removeProperty(property);
    };
  }, [property, family, url, ownFont, proxy]);
}
