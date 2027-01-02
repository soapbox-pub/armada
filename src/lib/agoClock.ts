import { nowSecs } from "@/lib/relayClock";

/** Shortest step of a relative label ("2m" → "3m"); ticking at half of it keeps a label ≤30 s late. */
const TICK_MS = 30_000;

// One clock for every relative label on screen. Only mounted labels subscribe,
// and each unsubscribes on unmount, so the set holds what is rendered.
let now = nowSecs();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function tick(): void {
  now = nowSecs();
  for (const listener of listeners) listener();
}

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function arm(): void {
  if (timer === undefined && visible()) timer = setInterval(tick, TICK_MS);
}

function disarm(): void {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
}

/** A hidden page's timers are throttled or frozen, so it stops, and catches up at once on return. */
function onVisibility(): void {
  if (visible()) {
    tick();
    arm();
  } else {
    disarm();
  }
}

export function subscribeAgoClock(listener: () => void): () => void {
  if (listeners.size === 0) {
    now = nowSecs();
    arm();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    if (typeof window !== "undefined") window.addEventListener("focus", onVisibility);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    disarm();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    if (typeof window !== "undefined") window.removeEventListener("focus", onVisibility);
  };
}

/** The clock's reading in unix seconds, moved by its ticks while anything listens. */
export function agoClockNow(): number {
  return listeners.size === 0 ? nowSecs() : now;
}
