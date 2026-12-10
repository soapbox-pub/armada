import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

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
  function makeWindow() {
    const win = new EventEmitter();
    win.bounds = { x: 10, y: 20, width: 1100, height: 750 };
    win.maximized = false;
    win.fullScreen = false;
    win.isDestroyed = () => false;
    win.isFullScreen = () => win.fullScreen;
    win.isMinimized = () => false;
    win.isMaximized = () => win.maximized;
    win.getNormalBounds = () => win.bounds;
    return win;
  }

  it("saves the normal bounds after a move or resize settles, and on close", () => {
    vi.useFakeTimers();
    try {
      const win = makeWindow();
      const save = vi.fn();
      trackWindowState(win, { save });
      win.emit("move");
      win.bounds = { x: 40, y: 60, width: 1200, height: 800 };
      win.emit("resize");
      expect(save).not.toHaveBeenCalled();
      vi.advanceTimersByTime(600);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenLastCalledWith({ x: 40, y: 60, width: 1200, height: 800, maximized: false });

      win.maximized = true;
      win.emit("close");
      expect(save).toHaveBeenLastCalledWith({ x: 40, y: 60, width: 1200, height: 800, maximized: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not remember fullscreen", () => {
    const win = makeWindow();
    const save = vi.fn();
    trackWindowState(win, { save });
    win.fullScreen = true;
    win.emit("close");
    expect(save).not.toHaveBeenCalled();
  });
});
