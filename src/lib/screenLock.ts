/**
 * Whether the device's screen is locked, from the Idle Detection API, so a DM's
 * text is shown in a notification only while it is unlocked (`PushPrefs.dmPreviews`).
 * Unknown counts as locked: a browser without the API, a denied permission, or a
 * page that stopped reporting never shows the text.
 */

import { readPushState, writePushState } from "@/lib/pushState";

export type ScreenState = "locked" | "unlocked";

/** What a live page last saw, for the service worker, which can't watch the screen itself. */
export interface ScreenStateReport {
  state: ScreenState;
  at: number;
}

export const SCREEN_STATE_KEY = "screen-state";
/** A page rewrites its report this often while it runs (throttled to ~1/min in the background). */
const HEARTBEAT_MS = 30_000;
/** Past this, a report is from a page that stopped running (frozen, closed) and says nothing. */
export const SCREEN_STATE_MAX_AGE_MS = 3 * 60_000;
/** The API's minimum; only `screenState` is read. */
const IDLE_THRESHOLD_MS = 60_000;

interface IdleDetectorLike extends EventTarget {
  screenState: ScreenState | null;
  start(options: { threshold: number; signal?: AbortSignal }): Promise<void>;
}

interface IdleDetectorClass {
  new (): IdleDetectorLike;
  requestPermission(): Promise<PermissionState>;
}

export type ScreenLockPermission = "unsupported" | PermissionState;

function detectorClass(): IdleDetectorClass | undefined {
  const ctor = (globalThis as { IdleDetector?: IdleDetectorClass }).IdleDetector;
  return typeof ctor === "function" ? ctor : undefined;
}

export function screenLockSupported(): boolean {
  return detectorClass() !== undefined;
}

export async function screenLockPermission(): Promise<ScreenLockPermission> {
  if (!screenLockSupported()) return "unsupported";
  try {
    const status = await navigator.permissions.query({ name: "idle-detection" as PermissionName });
    return status.state;
  } catch {
    return "prompt";
  }
}

/** Ask for the permission; needs a user gesture. Starts watching once granted. */
export async function requestScreenLockPermission(): Promise<ScreenLockPermission> {
  const ctor = detectorClass();
  if (!ctor) return "unsupported";
  try {
    const state = await ctor.requestPermission();
    if (state === "granted") void watchScreenLock();
    return state;
  } catch {
    return "denied";
  }
}

let current: ScreenState | undefined;
let watching: Promise<boolean> | undefined;

/** The page's own view: true only while a running detector says unlocked. */
export function screenUnlocked(): boolean {
  return current === "unlocked";
}

function report(): void {
  if (!current) return;
  const value: ScreenStateReport = { state: current, at: Date.now() };
  void writePushState(SCREEN_STATE_KEY, value).catch(() => {});
}

/**
 * Start watching (once per page) if the permission is already granted. Resolves
 * whether a detector is running.
 */
export function watchScreenLock(): Promise<boolean> {
  if (watching) return watching;
  const attempt: Promise<boolean> = (async () => {
    const ctor = detectorClass();
    if (!ctor || (await screenLockPermission()) !== "granted") return false;
    const detector = new ctor();
    detector.addEventListener("change", () => {
      current = detector.screenState ?? undefined;
      report();
    });
    await detector.start({ threshold: IDLE_THRESHOLD_MS });
    current = detector.screenState ?? undefined;
    report();
    setInterval(report, HEARTBEAT_MS);
    return true;
  })().catch(() => false);
  watching = attempt;
  // A page that couldn't start may be granted later: let the next call try again.
  void attempt.then((ok) => {
    if (!ok && watching === attempt) watching = undefined;
  });
  return attempt;
}

/** The worker's view: a fresh "unlocked" from a page that is still open. */
export function reportSaysUnlocked(report: ScreenStateReport | undefined, now: number): boolean {
  return report?.state === "unlocked" && now - report.at <= SCREEN_STATE_MAX_AGE_MS && report.at <= now + 60_000;
}

export async function readScreenStateReport(): Promise<ScreenStateReport | undefined> {
  try {
    return await readPushState<ScreenStateReport>(SCREEN_STATE_KEY);
  } catch {
    return undefined;
  }
}
