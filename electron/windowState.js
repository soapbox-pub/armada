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
// Sooner when the size may have to be put back, which the user sees happen.
const SUSPECT_DELAY_MS = 120;
const MAXIMIZE_TIMEOUT_MS = 2_000;
const FRAME_SLACK = 64;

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

const sameSize = (a, b) => a.width === b.width && a.height === b.height;

/**
 * Whether an unmaximized window came out at a size the window manager made up
 * rather than its own: most of the screen, or its own size less a frame. A
 * window snapped to half the screen on its way out of maximized is neither.
 */
function lostNormalSize(actual, normal, workArea) {
  if (sameSize(actual, normal)) return false;
  const nearlyNormal =
    Math.abs(actual.width - normal.width) <= FRAME_SLACK && Math.abs(actual.height - normal.height) <= FRAME_SLACK;
  return nearlyNormal || (actual.width >= workArea.width * 0.6 && actual.height >= workArea.height * 0.6);
}

/**
 * Saves the window's unmaximized bounds and maximized flag as they change, and
 * maximizes it first when `maximized` says the last launch ended that way (a
 * window opened hidden waits for its first show: maximizing would show it).
 *
 * The window is only believed when it is on screen and settled. Hidden,
 * minimized or still being maximized it reports itself unmaximized, and once
 * hidden or opened maximized, Linux window managers can report the maximized
 * size as the normal one, or unmaximize to it. So the last good bounds are
 * kept here, and `workAreaFor` (Linux) lets a lost size be put back.
 */
function trackWindowState(
  win,
  { save, maximized = false, workAreaFor = null, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout },
) {
  const state = { normal: win.getNormalBounds(), maximized };
  // Asked to maximize (or waiting to be shown for it), not yet seen to happen.
  let restoring = maximized;
  // Maximized, and the window's own idea of its normal bounds can't be trusted.
  let boundsSuspect = maximized;
  let timer = null;

  const cancel = () => {
    if (timer) clearTimeoutImpl(timer);
    timer = null;
  };
  const persist = () => {
    const { x, y, width, height } = state.normal;
    save({ x, y, width, height, maximized: state.maximized });
  };
  const readable = () => !restoring && win.isVisible() && !win.isMinimized() && !win.isFullScreen();

  const sample = () => {
    if (!readable()) return;
    const normal = win.getNormalBounds();
    if (win.isMaximized()) {
      state.maximized = true;
      if (!boundsSuspect && !sameSize(normal, win.getBounds())) state.normal = normal;
      return;
    }
    const wasSuspect = boundsSuspect;
    state.maximized = false;
    boundsSuspect = false;
    if (wasSuspect && workAreaFor) {
      const actual = win.getBounds();
      if (lostNormalSize(actual, state.normal, workAreaFor(actual))) {
        // The resize this causes is sampled in turn, with the new position.
        win.setSize(state.normal.width, state.normal.height);
        return;
      }
    }
    state.normal = normal;
  };
  const flush = () => {
    cancel();
    if (win.isDestroyed()) return;
    sample();
    persist();
  };
  const schedule = () => {
    cancel();
    timer = setTimeoutImpl(flush, boundsSuspect ? SUSPECT_DELAY_MS : SAVE_DELAY_MS);
  };

  for (const event of ["resize", "move", "unmaximize", "show", "restore"]) win.on(event, schedule);
  win.on("maximize", () => {
    restoring = false;
    state.maximized = true;
    schedule();
  });
  win.on("hide", () => {
    if (state.maximized) boundsSuspect = true;
  });
  win.on("minimize", () => {
    // A resize made just before is still unsaved, and unmaximized bounds stay readable.
    if (timer && !state.maximized) state.normal = win.getNormalBounds();
    flush();
  });
  win.on("close", flush);

  if (maximized) {
    const maximize = () => {
      if (win.isDestroyed()) return;
      win.maximize();
      // A window manager that won't maximize: go by what the window says.
      setTimeoutImpl(() => {
        restoring = false;
        if (!win.isDestroyed()) schedule();
      }, MAXIMIZE_TIMEOUT_MS);
    };
    if (win.isVisible()) maximize();
    else win.once("show", maximize);
  }
  return flush;
}

module.exports = {
  initialWindowBounds,
  lostNormalSize,
  readWindowState,
  trackWindowState,
  windowStatePath,
  writeWindowState,
};
