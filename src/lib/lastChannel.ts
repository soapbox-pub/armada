import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { getActivePubkey, subscribeActivePubkey } from "@/lib/activeAccount";

/**
 * The channel last open per community or server, per account and device. Not in
 * the app config: a config write replaces the context nearly every component
 * reads, and this one landed on every channel switch, re-rendering the whole app
 * (~1.5 s on a phone, just as the reader started scrolling).
 */

const KEY_PREFIX = "armada:last-channel:";
const EMPTY: Readonly<Record<string, string>> = Object.freeze({});

let cached: { pubkey: string | null; value: Readonly<Record<string, string>> } | undefined;
const listeners = new Set<() => void>();

function keyFor(pubkey: string | null): string {
  return `${KEY_PREFIX}${pubkey ?? ""}`;
}

/** The map for the active account. Stable between writes. */
export function getLastChannels(): Readonly<Record<string, string>> {
  const pubkey = getActivePubkey();
  if (cached?.pubkey === pubkey) return cached.value;
  let value = EMPTY;
  try {
    const raw = localStorage.getItem(keyFor(pubkey));
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      value = Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"));
    }
  } catch {
    // Unreadable reads as nothing remembered.
  }
  cached = { pubkey, value };
  return value;
}

function write(value: Readonly<Record<string, string>>): void {
  const pubkey = getActivePubkey();
  cached = { pubkey, value };
  try {
    localStorage.setItem(keyFor(pubkey), JSON.stringify(value));
  } catch {
    // Quota/private mode: remembered for this session only.
  }
  for (const listener of [...listeners]) listener();
}

/** Remember `channel` as the last open in `scope`. A no-op when it already is. */
export function rememberLastChannel(scope: string, channel: string): void {
  const current = getLastChannels();
  if (current[scope] === channel) return;
  write({ ...current, [scope]: channel });
}

/** The entry marking `scope` as last left on its All messages pane; never a channel scope. */
const allPaneKey = (scope: string) => `all:${scope}`;

/** Whether `scope` was last left on its All messages pane. */
export function lastViewWasAllPane(scope: string): boolean {
  return getLastChannels()[allPaneKey(scope)] === "1";
}

/** Record whether `scope` is being left on its All messages pane. A no-op when unchanged. */
export function rememberAllPane(scope: string, on: boolean): void {
  const current = getLastChannels();
  const key = allPaneKey(scope);
  if ((current[key] === "1") === on) return;
  const value = { ...current };
  if (on) value[key] = "1";
  else delete value[key];
  write(value);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const offAccount = subscribeActivePubkey(listener);
  return () => {
    listeners.delete(listener);
    offAccount();
  };
}

/** {@link getLastChannels}, re-rendering only the callers when it changes. */
export function useLastChannels(): Readonly<Record<string, string>> {
  return useSyncExternalStore(subscribe, getLastChannels, getLastChannels);
}

/** How long a channel must stay open before it becomes the remembered one. */
export const LAST_CHANNEL_SETTLE_MS = 1500;

/**
 * Remember `channel` in `scope` once it has stayed open {@link LAST_CHANNEL_SETTLE_MS}
 * (a write re-renders the callers). The pending write is flushed on leaving the
 * scope, unmounting, and when the page is hidden or unloaded: a closed tab never
 * unmounts, and a hidden one throttles the timer. Returns a stable `cancel`, which
 * drops the pending write (closing the channel stores its own value instead).
 */
export function useRememberLastChannel(scope: string | undefined, channel: string | undefined): () => void {
  const pending = useRef<((() => void) & { scope?: string }) | undefined>(undefined);
  useEffect(() => {
    if (!scope || !channel) return;
    if (pending.current && pending.current.scope !== scope) pending.current();
    const write = () => {
      // Superseded by a cancel or a newer write: its timer may still fire.
      if (pending.current !== write) return;
      pending.current = undefined;
      rememberLastChannel(scope, channel);
    };
    pending.current = Object.assign(write, { scope });
    const timer = setTimeout(write, LAST_CHANNEL_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [scope, channel]);
  useEffect(() => {
    const flush = () => pending.current?.();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);
  return useCallback(() => {
    pending.current = undefined;
  }, []);
}

/** Test seam. */
export function _resetLastChannelsForTests(): void {
  cached = undefined;
  listeners.clear();
}
