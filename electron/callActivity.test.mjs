import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

const { configureCallScheduling, createCallActivity } = createRequire(import.meta.url)("./callActivity.js");

function setup(platform = "darwin") {
  const powerSaveBlocker = { start: vi.fn(() => 0), stop: vi.fn() };
  const controller = createCallActivity({ platform, powerSaveBlocker });
  return { controller, powerSaveBlocker };
}

describe("background macOS calls", () => {
  it("keeps renderer priority separate from the window's timer throttling", () => {
    const commandLine = { appendSwitch: vi.fn() };
    configureCallScheduling({ platform: "darwin", commandLine });
    expect(commandLine.appendSwitch).toHaveBeenCalledWith("disable-renderer-backgrounding");
    const main = fs.readFileSync(new URL("./main.js", import.meta.url), "utf8");
    expect(main.indexOf("configureCallScheduling({")).toBeLessThan(main.indexOf("app.whenReady()"));
  });

  it.each(["linux", "win32"])("leaves %s scheduling and power policy alone", (platform) => {
    const commandLine = { appendSwitch: vi.fn() };
    configureCallScheduling({ platform, commandLine });
    expect(commandLine.appendSwitch).not.toHaveBeenCalled();
    const { controller, powerSaveBlocker } = setup(platform);
    controller.setActive(true);
    controller.clear();
    expect(powerSaveBlocker.start).not.toHaveBeenCalled();
    expect(powerSaveBlocker.stop).not.toHaveBeenCalled();
  });

  it("holds one app-suspension assertion per active call, including id zero", () => {
    const { controller, powerSaveBlocker } = setup();
    controller.setActive(false);
    expect(powerSaveBlocker.start).not.toHaveBeenCalled();
    controller.setActive(true);
    controller.setActive(true);
    expect(powerSaveBlocker.start).toHaveBeenCalledExactlyOnceWith("prevent-app-suspension");
    controller.setActive(false);
    controller.clear();
    expect(powerSaveBlocker.stop).toHaveBeenCalledExactlyOnceWith(0);
    controller.setActive(true);
    expect(powerSaveBlocker.start).toHaveBeenCalledTimes(2);
    controller.clear();
  });

  it("keeps a call on SPA/iframe navigation and releases it on reload, crash and destruction", () => {
    const { controller, powerSaveBlocker } = setup();
    const contents = new EventEmitter();
    controller.watch(contents);
    controller.setActive(true);
    contents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(powerSaveBlocker.stop).not.toHaveBeenCalled();
    contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(powerSaveBlocker.stop).toHaveBeenCalledTimes(1);
    controller.setActive(true);
    contents.emit("render-process-gone");
    expect(powerSaveBlocker.stop).toHaveBeenCalledTimes(2);
    controller.setActive(true);
    contents.emit("destroyed");
    expect(powerSaveBlocker.stop).toHaveBeenCalledTimes(3);
    expect(contents.listenerCount("did-start-navigation")).toBe(0);
  });
});
