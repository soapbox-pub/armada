import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  acquireSingleInstanceLock,
  appImageRelaunch,
  configureAutoUpdater,
  hasDeveloperIdUpdateSignature,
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

describe("AppImage relaunch", () => {
  const mounted = {
    APPIMAGE: "/home/u/Armada.AppImage",
    APPDIR: "/tmp/.mount_ArmadaAbc123",
    PATH: "/tmp/.mount_ArmadaAbc123:/tmp/.mount_ArmadaAbc123/usr/sbin:/usr/local/bin:/usr/bin",
    LD_LIBRARY_PATH: "/tmp/.mount_ArmadaAbc123/usr/lib",
    HOME: "/home/u",
  };

  it("spawns the AppImage file itself with this instance's arguments", () => {
    const plan = appImageRelaunch({
      platform: "linux",
      env: mounted,
      argv: ["/tmp/.mount_ArmadaAbc123/armada", "--no-sandbox"],
    });
    expect(plan.file).toBe("/home/u/Armada.AppImage");
    expect(plan.args).toEqual(["--no-sandbox"]);
  });

  it("drops the old mount from the search paths and marks the launch to wait for the lock", () => {
    const { env } = appImageRelaunch({ platform: "linux", env: { ...mounted, APPIMAGE_SILENT_INSTALL: "true" } });
    expect(env.PATH).toBe("/usr/local/bin:/usr/bin");
    expect(env.LD_LIBRARY_PATH).toBeUndefined();
    expect(env.HOME).toBe("/home/u");
    expect(env.APPIMAGE_SILENT_INSTALL).toBeUndefined();
    expect(env.ARMADA_APPIMAGE_RELAUNCH).toBe("1");
  });

  it("keeps a sibling directory that only shares the mount's prefix", () => {
    const env = { ...mounted, PATH: "/tmp/.mount_ArmadaAbc1234/bin:/usr/bin" };
    expect(appImageRelaunch({ platform: "linux", env }).env.PATH).toBe("/tmp/.mount_ArmadaAbc1234/bin:/usr/bin");
  });

  it("leaves everything but an AppImage to app.relaunch()", () => {
    expect(appImageRelaunch({ platform: "linux", env: {} })).toBeNull();
    expect(appImageRelaunch({ platform: "linux", env: { APPIMAGE: "Armada.AppImage" } })).toBeNull();
    expect(appImageRelaunch({ platform: "linux", env: { ...mounted, FLATPAK_ID: "buzz.armada.app" } })).toBeNull();
    expect(appImageRelaunch({ platform: "win32", env: mounted })).toBeNull();
  });

  it("waits for the quitting instance's lock when relaunched", async () => {
    let calls = 0;
    const requestLock = () => ++calls > 2;
    const env = { ARMADA_APPIMAGE_RELAUNCH: "1" };
    await expect(acquireSingleInstanceLock({ requestLock, env, sleep: () => Promise.resolve() })).resolves.toBe(true);
    expect(calls).toBe(3);
  });
});
