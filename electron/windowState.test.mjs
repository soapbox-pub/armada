import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { initialWindowBounds, readWindowState, trackWindowState, writeWindowState } = require("./windowState.js");

const defaults = { width: 1280, height: 832 };
const min = { width: 480, height: 600 };
const laptop = { x: 0, y: 0, width: 1920, height: 1050 };
const external = { x: 1920, y: 0, width: 2560, height: 1410 };

describe("window state file", () => {
  const dirs = [];
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "armada-winstate-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("round-trips what was written", () => {
    const userDataPath = dir();
    expect(readWindowState({ userDataPath })).toBeNull();
    writeWindowState({ x: 100, y: 50, width: 1500, height: 900, maximized: true }, { userDataPath });
    expect(readWindowState({ userDataPath })).toEqual({ x: 100, y: 50, width: 1500, height: 900, maximized: true });
  });

  it("ignores a corrupt or malformed file", () => {
    const userDataPath = dir();
    writeFileSync(join(userDataPath, "window-state.json"), "{not json");
    expect(readWindowState({ userDataPath })).toBeNull();
    writeFileSync(join(userDataPath, "window-state.json"), JSON.stringify({ width: -1, height: 800 }));
    expect(readWindowState({ userDataPath })).toBeNull();
    writeFileSync(join(userDataPath, "window-state.json"), JSON.stringify({ width: 900, height: 700, x: "a", y: 3 }));
    expect(readWindowState({ userDataPath })).toEqual({ width: 900, height: 700, maximized: false });
  });
});

describe("initialWindowBounds", () => {
  it("uses the defaults with nothing saved", () => {
    expect(initialWindowBounds(null, { workAreas: [laptop], defaults, min })).toEqual(defaults);
  });

  it("restores a position on a connected display, including a second monitor", () => {
    const state = { x: 2100, y: 80, width: 1600, height: 1000, maximized: false };
    expect(initialWindowBounds(state, { workAreas: [laptop, external], defaults, min })).toEqual({
      x: 2100,
      y: 80,
      width: 1600,
      height: 1000,
    });
  });

  it("drops a position on a display that is gone and fits the size to what is left", () => {
    const state = { x: 2100, y: 80, width: 2400, height: 1300, maximized: false };
    expect(initialWindowBounds(state, { workAreas: [laptop], defaults, min })).toEqual({ width: 1920, height: 1050 });
  });

  it("drops a position whose title bar is above the screen", () => {
    const state = { x: 100, y: -500, width: 1000, height: 800 };
    expect(initialWindowBounds(state, { workAreas: [laptop], defaults, min })).toEqual({ width: 1000, height: 800 });
  });

  it("keeps the size alone when no position was saved (Wayland)", () => {
    const state = { width: 1000, height: 700, maximized: false };
    expect(initialWindowBounds(state, { workAreas: [laptop], defaults, min })).toEqual({ width: 1000, height: 700 });
  });

  it("never goes below the window's minimum size", () => {
    const state = { x: 10, y: 10, width: 200, height: 100 };
    expect(initialWindowBounds(state, { workAreas: [laptop], defaults, min })).toEqual({
      x: 10,
      y: 10,
      width: 480,
      height: 600,
    });
  });
});

describe("trackWindowState", () => {
  const normal = { x: 200, y: 150, width: 900, height: 650 };
  const full = { x: 0, y: 0, width: 1920, height: 1050 };

  /** A window as Linux reports one: unmaximized while hidden or minimized. */
  function makeWindow({ visible = true } = {}) {
    const win = new EventEmitter();
    Object.assign(win, { bounds: { ...normal }, normalBounds: null, maximized: false, minimized: false, fullScreen: false, visible });
    win.isDestroyed = () => false;
    win.isVisible = () => win.visible;
    win.isFullScreen = () => win.fullScreen;
    win.isMinimized = () => win.minimized;
    win.isMaximized = () => win.maximized && !win.minimized;
    win.getBounds = () => win.bounds;
    win.getNormalBounds = () => win.normalBounds ?? win.bounds;
    win.maximize = vi.fn();
    win.setSize = vi.fn((width, height) => win.resizeTo({ ...win.bounds, width, height }));
    win.resizeTo = (bounds) => {
      win.bounds = bounds;
      win.emit("resize");
    };
    win.becomeMaximized = (normalBounds = win.bounds) => {
      win.maximized = true;
      win.normalBounds = normalBounds;
      win.emit("maximize");
      win.resizeTo(full);
    };
    win.becomeUnmaximized = (bounds) => {
      win.maximized = false;
      win.normalBounds = null;
      win.emit("unmaximize");
      win.resizeTo(bounds);
    };
    win.show = () => {
      win.visible = true;
      win.emit("show");
    };
    win.hide = () => {
      win.visible = false;
      win.emit("hide");
    };
    win.minimize = () => {
      win.minimized = true;
      if (win.maximized) win.emit("unmaximize");
      win.emit("minimize");
    };
    return win;
  }
  function track(win, options) {
    const save = vi.fn();
    trackWindowState(win, { save, workAreaFor: () => laptop, ...options });
    return save;
  }
  const settle = () => vi.advanceTimersByTime(3000);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("saves once a move or resize settles, and on close", () => {
    const win = makeWindow();
    const save = track(win);
    win.emit("move");
    win.resizeTo({ x: 40, y: 60, width: 1200, height: 800 });
    expect(save).not.toHaveBeenCalled();
    settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenLastCalledWith({ x: 40, y: 60, width: 1200, height: 800, maximized: false });

    win.resizeTo({ x: 40, y: 60, width: 1000, height: 700 });
    win.emit("close");
    expect(save).toHaveBeenLastCalledWith({ x: 40, y: 60, width: 1000, height: 700, maximized: false });
  });

  it("saves the bounds under a maximized window", () => {
    const win = makeWindow();
    const save = track(win);
    win.resizeTo({ ...normal, width: 1000 });
    win.becomeMaximized();
    settle();
    expect(save).toHaveBeenLastCalledWith({ ...normal, width: 1000, maximized: true });
  });

  it("keeps the state from before fullscreen", () => {
    const win = makeWindow();
    const save = track(win);
    win.fullScreen = true;
    win.resizeTo(full);
    win.emit("close");
    expect(save).toHaveBeenLastCalledWith({ ...normal, maximized: false });
  });

  it("stays maximized when quit from the tray without ever being opened", () => {
    const win = makeWindow({ visible: false });
    const save = track(win, { maximized: true });
    settle();
    expect(win.maximize).not.toHaveBeenCalled();
    win.emit("close");
    expect(save).toHaveBeenLastCalledWith({ ...normal, maximized: true });
  });

  it("stays maximized when quit before the window manager has maximized it", () => {
    const win = makeWindow();
    const save = track(win, { maximized: true });
    expect(win.maximize).toHaveBeenCalledTimes(1);
    win.emit("show");
    vi.advanceTimersByTime(600);
    win.emit("close");
    expect(save).toHaveBeenLastCalledWith({ ...normal, maximized: true });
  });

  it("goes by the window when the window manager never maximizes it", () => {
    const win = makeWindow();
    const save = track(win, { maximized: true });
    settle();
    expect(save).toHaveBeenLastCalledWith({ ...normal, maximized: false });
  });

  it("never takes the maximized size for the normal one after opening from the tray", () => {
    const win = makeWindow({ visible: false });
    const save = track(win, { maximized: true });
    win.show();
    expect(win.maximize).toHaveBeenCalledTimes(1);
    win.becomeMaximized(full);
    settle();
    win.hide();
    win.show();
    settle();
    expect(save).toHaveBeenLastCalledWith({ ...normal, maximized: true });
  });

  it.each([
    ["most of the screen", { x: 240, y: 39, width: 1440, height: 1002 }],
    ["its own size less a frame", { ...normal, height: 611 }],
  ])("puts the normal size back when it unmaximizes to %s", (_name, lost) => {
    const win = makeWindow();
    const save = track(win, { maximized: true });
    win.becomeMaximized(full);
    settle();
    win.becomeUnmaximized(lost);
    settle();
    expect(win.setSize).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenLastCalledWith({ ...lost, width: 900, height: 650, maximized: false });

    // Only that once: the user's own resize afterwards stands.
    win.resizeTo({ x: 0, y: 0, width: 1700, height: 1000 });
    settle();
    expect(win.setSize).toHaveBeenCalledTimes(1);
  });

  it("leaves a window snapped to half the screen alone", () => {
    const win = makeWindow();
    const save = track(win, { maximized: true });
    win.becomeMaximized(full);
    settle();
    win.becomeUnmaximized({ x: 0, y: 0, width: 960, height: 1050 });
    settle();
    expect(win.setSize).not.toHaveBeenCalled();
    expect(save).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 960, height: 1050, maximized: false });
  });

  it("never resizes the window where no work area is given (Windows, macOS)", () => {
    const win = makeWindow();
    track(win, { maximized: true, workAreaFor: null });
    win.becomeMaximized(full);
    settle();
    win.becomeUnmaximized({ x: 0, y: 0, width: 1440, height: 1002 });
    settle();
    expect(win.setSize).not.toHaveBeenCalled();
  });

  it("saves a resize or maximize made just before minimizing", () => {
    const resized = makeWindow();
    const saveResized = track(resized);
    resized.resizeTo({ ...normal, width: 1000, height: 700 });
    resized.minimize();
    resized.emit("close");
    expect(saveResized).toHaveBeenLastCalledWith({ ...normal, width: 1000, height: 700, maximized: false });

    const maximized = makeWindow();
    const saveMaximized = track(maximized);
    maximized.becomeMaximized();
    maximized.normalBounds = full;
    maximized.minimize();
    settle();
    maximized.emit("close");
    expect(saveMaximized).toHaveBeenLastCalledWith({ ...normal, maximized: true });
  });
});
