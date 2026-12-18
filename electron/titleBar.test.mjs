import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  overlayColors,
  readSystemTitleBar,
  titleBarLayout,
  titleBarWindowOptions,
  writeSystemTitleBar,
} = require("./titleBar.js");

const colors = { background: "#100b15", foreground: "#efe9dc" };

describe("title bar choice", () => {
  const dirs = [];
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "armada-titlebar-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("is the system's until Armada's is chosen, and back by removing its file", () => {
    const userDataPath = dir();
    expect(readSystemTitleBar({ userDataPath })).toBe(true);
    writeSystemTitleBar(false, { userDataPath });
    expect(readFileSync(join(userDataPath, "custom-title-bar"), "utf8")).toBe("on\n");
    expect(readSystemTitleBar({ userDataPath })).toBe(false);
    writeSystemTitleBar(true, { userDataPath });
    expect(readSystemTitleBar({ userDataPath })).toBe(true);
    expect(readSystemTitleBar({})).toBe(true);
  });
});

describe("title bar window options", () => {
  it("hides the frame behind a themed overlay on Windows and Linux", () => {
    for (const platform of ["win32", "linux"]) {
      expect(titleBarWindowOptions({ platform, system: false, ...colors })).toEqual({
        titleBarStyle: "hidden",
        titleBarOverlay: { color: "#100b15", symbolColor: "#efe9dc", height: 32 },
      });
      expect(titleBarLayout({ platform, system: false })).toEqual({ height: 32, controls: "right" });
    }
  });

  it("keeps the traffic lights on macOS, centred in the bar", () => {
    expect(titleBarWindowOptions({ platform: "darwin", system: false, ...colors })).toEqual({
      titleBarStyle: "hidden",
      titleBarOverlay: { height: 32 },
      trafficLightPosition: { x: 12, y: 10 },
    });
    expect(titleBarLayout({ platform: "darwin", system: false })).toEqual({ height: 32, controls: "left" });
  });

  it("leaves the system frame when chosen, or on a platform it doesn't know", () => {
    for (const [platform, system] of [["linux", true], ["win32", true], ["darwin", true], ["freebsd", false]]) {
      expect(titleBarWindowOptions({ platform, system, ...colors })).toEqual({});
      expect(titleBarLayout({ platform, system })).toBeNull();
    }
  });
});

describe("overlay colours", () => {
  it("accepts only a pair of #rrggbb colours", () => {
    expect(overlayColors(colors)).toEqual({ color: "#100b15", symbolColor: "#efe9dc" });
    expect(overlayColors({ background: "red", foreground: "#efe9dc" })).toBeNull();
    expect(overlayColors({ background: "#100b15" })).toBeNull();
    expect(overlayColors({ background: "#100b15;x", foreground: "#efe9dc" })).toBeNull();
    expect(overlayColors(null)).toBeNull();
  });
});
