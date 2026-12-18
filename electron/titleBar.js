const fs = require("node:fs");
const path = require("node:path");

// Armada's own title bar: the OS frame is hidden and the page draws a themed,
// draggable bar (src/components/DesktopTitleBar.tsx). The window controls stay
// native: Electron's Window Controls Overlay on Windows and Linux, the traffic
// lights on macOS, so they still work when the page is blank or crashed.
// Settings › Desktop can go back to the system title bar; the frame is fixed
// when the window is created, so a change applies from the next launch.

const FILE = "system-title-bar";
/** CSS pixels; the overlay's buttons and the page's bar share it. */
const TITLE_BAR_HEIGHT = 32;
const PLATFORMS = new Set(["win32", "linux", "darwin"]);
const HEX = /^#[0-9a-f]{6}$/i;

function systemTitleBarPath(userDataPath) {
  return path.join(userDataPath, FILE);
}

/** Whether the user chose the system title bar. */
function readSystemTitleBar({ userDataPath, fsImpl = fs } = {}) {
  if (!userDataPath) return false;
  try {
    return fsImpl.readFileSync(systemTitleBarPath(userDataPath), "utf8").trim() === "on";
  } catch {
    return false;
  }
}

function writeSystemTitleBar(on, { userDataPath, fsImpl = fs } = {}) {
  if (!userDataPath) return false;
  fsImpl.mkdirSync(userDataPath, { recursive: true });
  if (on) fsImpl.writeFileSync(systemTitleBarPath(userDataPath), "on\n", { mode: 0o600 });
  else fsImpl.rmSync(systemTitleBarPath(userDataPath), { force: true });
  return true;
}

/** Whether this window draws Armada's title bar. */
function customTitleBar({ platform, system }) {
  return !system && PLATFORMS.has(platform);
}

/** The `{ color, symbolColor }` pair, or null unless both are `#rrggbb`. */
function overlayColors(input) {
  const color = input?.background;
  const symbolColor = input?.foreground;
  if (typeof color !== "string" || typeof symbolColor !== "string") return null;
  if (!HEX.test(color) || !HEX.test(symbolColor)) return null;
  return { color, symbolColor };
}

/**
 * BrowserWindow options for the frame. `titleBarOverlay` on macOS draws
 * nothing; it gives the page the `titlebar-area-*` env() values that place
 * its bar beside the traffic lights.
 */
function titleBarWindowOptions({ platform, system, background, foreground }) {
  if (!customTitleBar({ platform, system })) return {};
  if (platform === "darwin") {
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: { height: TITLE_BAR_HEIGHT },
      // Centres the 12 px lights in the bar.
      trafficLightPosition: { x: 12, y: (TITLE_BAR_HEIGHT - 12) / 2 },
    };
  }
  const colors = overlayColors({ background, foreground });
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: { ...colors, height: TITLE_BAR_HEIGHT },
  };
}

/** What the page is told about the bar to draw, or null for the system frame. */
function titleBarLayout({ platform, system }) {
  if (!customTitleBar({ platform, system })) return null;
  return { height: TITLE_BAR_HEIGHT, controls: platform === "darwin" ? "left" : "right" };
}

module.exports = {
  TITLE_BAR_HEIGHT,
  customTitleBar,
  overlayColors,
  readSystemTitleBar,
  systemTitleBarPath,
  titleBarLayout,
  titleBarWindowOptions,
  writeSystemTitleBar,
};
