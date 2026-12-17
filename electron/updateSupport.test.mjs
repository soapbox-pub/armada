import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  acquireSingleInstanceLock,
  configureAutoUpdater,
  hasDeveloperIdUpdateSignature,
  relaunchOptions,
  supportsSelfUpdate,
} = require("./updateSupport.js");

const supported = (overrides) =>
  supportsSelfUpdate({
    isPackaged: true,
    platform: "win32",
    env: {},
    ...overrides,
  });

describe("desktop self-update ownership", () => {
  it("assigns installed Windows NSIS builds an update owner", () => {
    expect(supported({ platform: "win32" })).toBe(true);
  });

  it("leaves Windows portable and Store builds externally managed", () => {
    expect(
      supported({
        platform: "win32",
        env: { PORTABLE_EXECUTABLE_FILE: "Armada.exe" },
      }),
    ).toBe(false);
    expect(
      supported({
        platform: "win32",
        env: { PORTABLE_EXECUTABLE_DIR: "C:\\Armada" },
      }),
    ).toBe(false);
    expect(supported({ platform: "win32", isWindowsStore: true })).toBe(false);
  });

  it("enables normal macOS builds but not MAS or cross-built archives", () => {
    expect(supported({ platform: "darwin" })).toBe(true);
    expect(supported({ platform: "darwin", isMas: true })).toBe(false);
    expect(supported({ platform: "darwin", macUpdateDisabled: true })).toBe(false);
  });

  it("enables only AppImage on Linux", () => {
    expect(supported({ platform: "linux", env: { APPIMAGE: "/opt/Armada.AppImage" } })).toBe(true);
    expect(
      supported({
        platform: "linux",
        env: { APPIMAGE: "/opt/Armada.AppImage", FLATPAK_ID: "buzz.armada.app" },
      }),
    ).toBe(false);
    expect(supported({ platform: "linux", env: {} })).toBe(false);
  });

  it("never updates unpackaged or unknown builds", () => {
    expect(supported({ isPackaged: false })).toBe(false);
    expect(supported({ platform: "freebsd" })).toBe(false);
  });

  it("distinguishes Developer ID signatures from ad-hoc macOS signatures", () => {
    expect(
      hasDeveloperIdUpdateSignature(
        "Authority=Developer ID Application: Armada LLC (ABCDE12345)\nTeamIdentifier=ABCDE12345",
      ),
    ).toBe(true);
    expect(hasDeveloperIdUpdateSignature("Signature=adhoc\nTeamIdentifier=not set")).toBe(false);
    expect(hasDeveloperIdUpdateSignature("")).toBe(false);
  });
});

describe("automatic update policy", () => {
  it("downloads and installs supported packages without a signing prerequisite", () => {
    const updater = {};
    configureAutoUpdater(updater);
    expect(updater).toEqual({
      autoDownload: true,
      autoInstallOnAppQuit: true,
      allowDowngrade: false,
      // The feed is a content-addressed release event, which names no blockmap
      // and no web installer. Both would be requests that can only 404.
      disableDifferentialDownload: true,
      disableWebInstaller: true,
    });
  });
});

describe("single-instance lock after an AppImage update", () => {
  const lockFreeAfter = (failures) => {
    let calls = 0;
    const requestLock = () => ++calls > failures;
    return { requestLock, calls: () => calls };
  };
  const sleep = () => Promise.resolve();

  it("takes a free lock at once", async () => {
    const lock = lockFreeAfter(0);
    await expect(acquireSingleInstanceLock({ requestLock: lock.requestLock, env: {}, sleep })).resolves.toBe(true);
    expect(lock.calls()).toBe(1);
  });

  it("leaves an ordinary second launch to the running instance", async () => {
    const lock = lockFreeAfter(1);
    await expect(acquireSingleInstanceLock({ requestLock: lock.requestLock, env: { APPIMAGE: "/a" }, sleep })).resolves.toBe(false);
    expect(lock.calls()).toBe(1);
  });

  it("waits for the old instance to quit when started by the updater", async () => {
    const lock = lockFreeAfter(4);
    const env = { APPIMAGE: "/a", APPIMAGE_SILENT_INSTALL: "true" };
    await expect(acquireSingleInstanceLock({ requestLock: lock.requestLock, env, sleep })).resolves.toBe(true);
    expect(lock.calls()).toBe(5);
  });

  it("gives up once the old instance outlasts the timeout", async () => {
    const lock = lockFreeAfter(Infinity);
    const env = { APPIMAGE_SILENT_INSTALL: "true" };
    await expect(
      acquireSingleInstanceLock({ requestLock: lock.requestLock, env, timeoutMs: 2000, intervalMs: 500, sleep }),
    ).resolves.toBe(false);
    expect(lock.calls()).toBe(5);
  });

  it("never waits in the install-on-quit run, which the old instance waits on", async () => {
    const lock = lockFreeAfter(1);
    const env = { APPIMAGE_SILENT_INSTALL: "true", APPIMAGE_EXIT_AFTER_INSTALL: "true" };
    await expect(acquireSingleInstanceLock({ requestLock: lock.requestLock, env, sleep })).resolves.toBe(false);
    expect(lock.calls()).toBe(1);
  });
});

describe("relaunch target", () => {
  it("relaunches the AppImage file, not its unmounted executable", () => {
    expect(relaunchOptions({ platform: "linux", env: { APPIMAGE: "/home/u/Armada.AppImage" } })).toEqual({
      execPath: "/home/u/Armada.AppImage",
    });
  });

  it("relaunches the running executable everywhere else", () => {
    expect(relaunchOptions({ platform: "linux", env: {} })).toBeUndefined();
    expect(relaunchOptions({ platform: "win32", env: { APPIMAGE: "/x" } })).toBeUndefined();
  });
});
