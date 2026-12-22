"use strict";

const { execFile } = require("node:child_process");

const STATUS_NOTIFIER_WATCHER = "org.kde.StatusNotifierWatcher";

function statusNotifierWatcherOwned(stdout) {
  return /^\(\s*true\s*,?\s*\)$/.test(String(stdout).trim());
}

function parseStatusNotifierItems(stdout) {
  return Array.from(String(stdout).matchAll(/'([^']+)'/g), (match) => match[1]);
}

function legacyX11TrayLikelyAvailable(env = process.env) {
  const sessionType = String(env.XDG_SESSION_TYPE || "").toLowerCase();
  const desktop = `${env.XDG_CURRENT_DESKTOP || ""}:${env.DESKTOP_SESSION || ""}`.toLowerCase();

  // GtkStatusIcon cannot provide a visible fallback in a native Wayland
  // session. GNOME also removed its legacy XEmbed tray, including on X11.
  if (sessionType === "wayland" || env.WAYLAND_DISPLAY) return false;
  if (desktop.includes("gnome")) return false;

  return Boolean(env.DISPLAY);
}

function canUseLinuxTray({ watcherOwned = false, env = process.env } = {}) {
  return watcherOwned || legacyX11TrayLikelyAvailable(env);
}

function queryDbusNameOwned(name, execFileImpl = execFile) {
  return new Promise((resolve) => {
    execFileImpl(
      "gdbus",
      [
        "call",
        "--session",
        "--dest",
        "org.freedesktop.DBus",
        "--object-path",
        "/org/freedesktop/DBus",
        "--method",
        "org.freedesktop.DBus.NameHasOwner",
        name,
      ],
      { timeout: 1_500, windowsHide: true },
      (error, stdout) => resolve(!error && statusNotifierWatcherOwned(stdout)),
    );
  });
}

function queryStatusNotifierWatcher(execFileImpl = execFile) {
  return queryDbusNameOwned(STATUS_NOTIFIER_WATCHER, execFileImpl);
}

function queryStatusNotifierItems(execFileImpl = execFile) {
  return new Promise((resolve) => {
    execFileImpl(
      "gdbus",
      [
        "call",
        "--session",
        "--dest",
        STATUS_NOTIFIER_WATCHER,
        "--object-path",
        "/StatusNotifierWatcher",
        "--method",
        "org.freedesktop.DBus.Properties.Get",
        STATUS_NOTIFIER_WATCHER,
        "RegisteredStatusNotifierItems",
      ],
      { timeout: 1_500, windowsHide: true },
      (error, stdout) => resolve(error ? null : parseStatusNotifierItems(stdout)),
    );
  });
}

async function detectLinuxTrayEnvironment({ env = process.env, execFileImpl = execFile } = {}) {
  const watcherOwned = await queryStatusNotifierWatcher(execFileImpl);
  const registeredItems = watcherOwned
    ? await queryStatusNotifierItems(execFileImpl)
    : [];
  return {
    registeredItems,
    watcherOwned,
    supported: canUseLinuxTray({ watcherOwned, env }),
  };
}

/**
 * Whether this Electron draws its windows through Wayland rather than X11:
 * an explicit --ozone-platform(-hint), else Electron's default `auto`, which
 * picks Wayland in a Wayland session.
 */
function linuxWindowsUseWayland({ env = process.env, ozonePlatform = "", ozonePlatformHint = "" } = {}) {
  for (const choice of [ozonePlatform, ozonePlatformHint]) {
    const value = String(choice || "").toLowerCase();
    if (value === "wayland") return true;
    if (value === "x11") return false;
  }
  return String(env.XDG_SESSION_TYPE || "").toLowerCase() === "wayland" || Boolean(env.WAYLAND_DISPLAY);
}

/**
 * Restore, show and focus a window, as a tray click asks.
 *
 * Under Wayland, Chromium's restore() cannot unminimize (xdg-shell has no
 * request for it), and the activation focus() asks for carries no input
 * serial of ours after a tray click, so the compositor only marks the window
 * as demanding attention. Mapping a fresh toplevel (hide, then show) brings it
 * back, whether the minimize was ours or the compositor's, which Chromium
 * never learns of.
 */
function raiseWindow(win, { wayland = false } = {}) {
  if (win.isMinimized()) win.restore();
  if (wayland && win.isVisible() && !win.isFocused()) win.hide();
  win.show();
  win.focus();
}

async function detectLinuxTraySupport(options) {
  return (await detectLinuxTrayEnvironment(options)).supported;
}

module.exports = {
  STATUS_NOTIFIER_WATCHER,
  canUseLinuxTray,
  detectLinuxTrayEnvironment,
  detectLinuxTraySupport,
  legacyX11TrayLikelyAvailable,
  linuxWindowsUseWayland,
  parseStatusNotifierItems,
  queryDbusNameOwned,
  queryStatusNotifierItems,
  queryStatusNotifierWatcher,
  raiseWindow,
  statusNotifierWatcherOwned,
};
