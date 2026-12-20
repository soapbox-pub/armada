"use strict";

const path = require("node:path");

/**
 * Decide whether this package format has a safe, writable self-update path.
 * Keep this independent of Electron so every release format can be tested on
 * the Linux CI runner that produces Armada's installers.
 */
function supportsSelfUpdate({
  isPackaged,
  platform,
  env = {},
  isMas = false,
  isWindowsStore = false,
  macUpdateDisabled = false,
}) {
  if (!isPackaged) return false;

  if (platform === "win32") {
    // Squirrel/NSIS installs have an update owner; portable and Store packages
    // do not. electron-builder supplies these PORTABLE_* variables itself.
    return (
      !isWindowsStore &&
      !env.PORTABLE_EXECUTABLE_FILE &&
      !env.PORTABLE_EXECUTABLE_DIR
    );
  }

  if (platform === "darwin") {
    return !isMas && !macUpdateDisabled;
  }

  if (platform === "linux") {
    // AppImage is the sole edition electron-updater owns on Linux. A deb stays
    // owned by apt and must never have files replaced behind its package
    // manager. A Flatpak is excluded for a different reason: its `/app` is a
    // read-only OSTree mount no process can rewrite in place, and
    // electron-updater has no installer for the format at all. Its web app
    // still updates from the site (main.js, checkForWebUpdate), like every
    // edition's; only its shell waits for `flatpak update`.
    return Boolean(env.APPIMAGE) && !env.FLATPAK_ID;
  }

  return false;
}

function hasDeveloperIdUpdateSignature(signatureDetails) {
  const details = String(signatureDetails || "");
  return (
    !details.includes("Signature=adhoc") &&
    /^Authority=Developer ID Application:/m.test(details)
  );
}

/**
 * Arm electron-updater after `supportsSelfUpdate()` has assigned ownership to
 * this package. An installed NSIS build follows the same policy whether or not
 * it carries Authenticode: signing adds an independent publisher identity, but
 * is not a prerequisite for a user-selected install to update itself.
 */
function configureAutoUpdater(autoUpdater) {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  // Differential download needs a .blockmap fetched from a path derived from
  // the payload's URL — `<url>.blockmap` for NSIS, a byte range of the payload
  // itself for AppImage. Neither exists for a content-addressed artifact: a
  // blockmap is different bytes and so a different hash, at an unrelated URL
  // the release event doesn't name. Leaving it on would spend a failed request
  // per check and then full-download anyway.
  autoUpdater.disableDifferentialDownload = true;
  // There is no NSIS web installer in this build, and saying so is what stops
  // electron-updater warning about it on every Windows download.
  autoUpdater.disableWebInstaller = true;
}

// Set on an AppImage this instance relaunches itself (appImageRelaunch), which
// starts before this one has quit and so waits for its lock like an update.
const RELAUNCH_ENV = "ARMADA_APPIMAGE_RELAUNCH";

/**
 * Take the single-instance lock, waiting for it when this launch is the
 * updated AppImage electron-updater started, or one an instance relaunched.
 * AppImageUpdater.doInstall spawns the new file (with APPIMAGE_SILENT_INSTALL)
 * before the old process has quit, so the lock is still held and the update
 * would otherwise exit as a second instance. APPIMAGE_EXIT_AFTER_INSTALL marks
 * the install-on-quit run, where the old process waits on this one, so that
 * one never waits.
 */
async function acquireSingleInstanceLock({
  requestLock,
  env = {},
  timeoutMs = 30_000,
  intervalMs = 500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (requestLock()) return true;
  const updated = env.APPIMAGE_SILENT_INSTALL === "true" && !env.APPIMAGE_EXIT_AFTER_INSTALL;
  if (!updated && env[RELAUNCH_ENV] !== "1") return false;
  for (let waited = 0; waited < timeoutMs; waited += intervalMs) {
    await sleep(intervalMs);
    if (requestLock()) return true;
  }
  return false;
}

function isWithin(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/**
 * How to relaunch a Linux AppImage, or null to use app.relaunch(). Electron's
 * relauncher is started through Chromium's LaunchProcess, which sets
 * PR_SET_NO_NEW_PRIVS, and that is inherited by what it runs: the AppImage
 * runtime's setuid fusermount then cannot mount ("Cannot mount AppImage,
 * please check your FUSE setup."). So the file is spawned from Node instead,
 * with this mount's PATH and LD_LIBRARY_PATH entries dropped, since AppRun
 * prepends the new mount's own.
 */
function appImageRelaunch({ platform, env = {}, argv = [] }) {
  const file = String(env.APPIMAGE || "");
  if (platform !== "linux" || env.FLATPAK_ID || !path.isAbsolute(file) || file.includes("\0")) return null;
  const childEnv = { ...env, [RELAUNCH_ENV]: "1" };
  delete childEnv.APPIMAGE_SILENT_INSTALL;
  delete childEnv.APPIMAGE_EXIT_AFTER_INSTALL;
  const appDir = env.APPDIR;
  if (appDir && path.isAbsolute(appDir)) {
    for (const name of ["PATH", "LD_LIBRARY_PATH"]) {
      if (typeof env[name] !== "string") continue;
      const kept = env[name]
        .split(path.delimiter)
        .filter((entry) => entry && !(path.isAbsolute(entry) && isWithin(entry, appDir)));
      if (kept.length > 0) childEnv[name] = kept.join(path.delimiter);
      else delete childEnv[name];
    }
  }
  return { file, args: argv.slice(1), env: childEnv };
}

module.exports = {
  RELAUNCH_ENV,
  acquireSingleInstanceLock,
  appImageRelaunch,
  configureAutoUpdater,
  hasDeveloperIdUpdateSignature,
  supportsSelfUpdate,
};
