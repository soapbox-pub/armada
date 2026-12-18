import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readPushState } from "@/lib/pushState";
import type { ScreenStateReport } from "@/lib/screenLock";

const MINUTE = 60_000;

describe("reportSaysUnlocked", () => {
  it("trusts only a fresh unlocked report", async () => {
    const { reportSaysUnlocked } = await import("@/lib/screenLock");
    const now = 1_800_000_000_000;
    expect(reportSaysUnlocked({ state: "unlocked", at: now - MINUTE }, now)).toBe(true);
    expect(reportSaysUnlocked({ state: "locked", at: now }, now)).toBe(false);
    expect(reportSaysUnlocked({ state: "unlocked", at: now - 4 * MINUTE }, now)).toBe(false);
    expect(reportSaysUnlocked({ state: "unlocked", at: now + 10 * MINUTE }, now)).toBe(false);
    expect(reportSaysUnlocked(undefined, now)).toBe(false);
  });
});

describe("watchScreenLock", () => {
  class FakeDetector extends EventTarget {
    static instance: FakeDetector | undefined;
    static permission: PermissionState = "granted";
    static requestPermission = vi.fn(async () => FakeDetector.permission);
    screenState: "locked" | "unlocked" | null = "unlocked";
    constructor() {
      super();
      FakeDetector.instance = this;
    }
    async start() {}
    set(state: "locked" | "unlocked") {
      this.screenState = state;
      this.dispatchEvent(new Event("change"));
    }
  }

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("indexedDB", new IDBFactory());
    FakeDetector.instance = undefined;
    FakeDetector.permission = "granted";
  });
  afterEach(() => vi.unstubAllGlobals());

  const stubPermission = () => vi.stubGlobal("navigator", {
    permissions: { query: async () => ({ state: FakeDetector.permission }) },
  });

  it("follows the detector and reports each change for the worker", async () => {
    vi.stubGlobal("IdleDetector", FakeDetector);
    stubPermission();
    const lock = await import("@/lib/screenLock");
    expect(lock.screenUnlocked()).toBe(false);
    expect(await lock.watchScreenLock()).toBe(true);
    expect(lock.screenUnlocked()).toBe(true);

    FakeDetector.instance!.set("locked");
    expect(lock.screenUnlocked()).toBe(false);
    await vi.waitFor(async () => {
      const stored = await readPushState<ScreenStateReport>(lock.SCREEN_STATE_KEY);
      expect(stored?.state).toBe("locked");
    });
  });

  it("counts the screen as locked without the API or its permission", async () => {
    stubPermission();
    let lock = await import("@/lib/screenLock");
    expect(lock.screenLockSupported()).toBe(false);
    expect(await lock.screenLockPermission()).toBe("unsupported");
    expect(await lock.watchScreenLock()).toBe(false);
    expect(lock.screenUnlocked()).toBe(false);

    vi.resetModules();
    vi.stubGlobal("IdleDetector", FakeDetector);
    FakeDetector.permission = "denied";
    lock = await import("@/lib/screenLock");
    expect(await lock.watchScreenLock()).toBe(false);
    expect(FakeDetector.instance).toBeUndefined();
    expect(lock.screenUnlocked()).toBe(false);
  });
});
