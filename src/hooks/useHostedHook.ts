import { createElement, useCallback, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";

/**
 * Run a hook in a child component that renders nothing, and hand its result to
 * the caller only when it changes, shallowly. A hook's own state updates re-render
 * the component that calls it whatever it returns, so a store re-read or a read
 * stamp moving inside, say, an unread-badge hook re-rendered the whole Concord
 * page (several times per arriving message, ~9-20 ms each on a phone) to hand
 * back the same badges. Hosted, those updates re-render only the host.
 *
 * Render the returned element anywhere under the same providers the hook needs.
 * Until the host has run (the first render) the caller sees `initial`; the host
 * reports from a layout effect, so the update lands before the first paint. The
 * hook should return only what the caller reads: a field whose identity changes
 * on every update (a callback over read state) defeats the comparison.
 */
export function useHostedHook<R extends object>(use: () => R, initial: R): [R, ReactElement] {
  const [value, setValue] = useState(initial);
  const report = useCallback((next: R) => setValue(next), []);
  // Unique per caller: hosts are rendered side by side, and a shared key lets React
  // hand one host's hooks to another.
  const key = useId();
  return [value, createElement(HookHost<R>, { key, use, report })];
}

function HookHost<R extends object>({ use, report }: { use: () => R; report: (value: R) => void }): null {
  const value = use();
  const sent = useRef<R | null>(null);
  useLayoutEffect(() => {
    if (sent.current !== null && shallowEqual(sent.current, value)) return;
    sent.current = value;
    report(value);
  });
  return null;
}

function shallowEqual(a: object, b: object): boolean {
  if (a === b) return true;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}
