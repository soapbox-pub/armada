const fs = require("node:fs");
const path = require("node:path");

// The main window's last size, position and maximized state, so the next launch
// opens where the last one closed. Positions are restored only onto a display
// that is still connected; Wayland exposes no window position at all, so there
// the size and maximized state carry over and the compositor places the window.

const FILE = "window-state.json";
// How much of the title bar must land on a display for a saved position to count.
const MIN_VISIBLE = 64;
const SAVE_DELAY_MS = 500;

function windowStatePath(userDataPath) {
  return path.join(userDataPath, FILE);
}

const isInt = (value) => Number.isSafeInteger(value);

function readWindowState({ userDataPath, fsImpl = fs } = {}) {
  if (!userDataPath) return null;
  let parsed;
  try {
    parsed = JSON.parse(fsImpl.readFileSync(windowStatePath(userDataPath), "utf8"));
  } catch {
    return null;
  }
  if (!parsed || !isInt(parsed.width) || !isInt(parsed.height) || parsed.width <= 0 || parsed.height <= 0) {
    return null;
  }
  const state = { width: parsed.width, height: parsed.height, maximized: parsed.maximized === true };
  if (isInt(parsed.x) && isInt(parsed.y)) {
    state.x = parsed.x;
    state.y = parsed.y;
  }
  return state;
}

function writeWindowState(state, { userDataPath, fsImpl = fs } = {}) {
  if (!userDataPath) return false;
  try {
    fsImpl.mkdirSync(userDataPath, { recursive: true });
    fsImpl.writeFileSync(windowStatePath(userDataPath), JSON.stringify(state) + "\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function overlap(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? { w, h } : null;
}

/**
 * The BrowserWindow bounds to open with: the saved size, kept within the
 * largest work area, and the saved position only when the window's top strip
 * still lands on a connected display (a monitor unplugged since would otherwise
 * open it off-screen).
 */
function initialWindowBounds(state, { workAreas = [], defaults, min = { width: 0, height: 0 } }) {
  if (!state) return { ...defaults };
  let { width, height } = state;
  if (workAreas.length) {
    const maxWidth = Math.max(...workAreas.map((a) => a.width));
    const maxHeight = Math.max(...workAreas.map((a) => a.height));
    width = Math.min(width, maxWidth);
    height = Math.min(height, maxHeight);
  }
  width = Math.max(width, min.width);
  height = Math.max(height, min.height);
  const bounds = { width, height };
  if (state.x !== undefined && state.y !== undefined) {
    const titleStrip = { x: state.x, y: state.y, width, height: Math.min(height, MIN_VISIBLE) };
    const visible = workAreas.some((area) => {
      const o = overlap(titleStrip, area);
      return o && o.w >= Math.min(MIN_VISIBLE, width) && o.h > 0;
    });
    if (visible) {
      bounds.x = state.x;
      bounds.y = state.y;
    }
  }
  return bounds;
}

/**
 * Saves the window's normal (unmaximized) bounds and maximized flag as it is
 * moved, resized, maximized or closed. Fullscreen is not remembered: the bounds
 * underneath it are kept instead.
 */
function trackWindowState(win, { save, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout }) {
  let timer = null;
  const flush = () => {
    if (timer) clearTimeoutImpl(timer);
    timer = null;
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    const { x, y, width, height } = win.getNormalBounds();
    save({ x, y, width, height, maximized: win.isMaximized() });
  };
  const schedule = () => {
    if (timer) clearTimeoutImpl(timer);
    timer = setTimeoutImpl(flush, SAVE_DELAY_MS);
  };
  for (const event of ["resize", "move", "maximize", "unmaximize"]) win.on(event, schedule);
  win.on("close", flush);
  return flush;
}

module.exports = { initialWindowBounds, readWindowState, trackWindowState, windowStatePath, writeWindowState };
