"use strict";

/** Timer throttling and renderer process priority are separate Chromium controls. */
function configureCallScheduling({ commandLine, platform = process.platform }) {
  if (platform === "darwin") commandLine.appendSwitch("disable-renderer-backgrounding");
}

/** A call keeps processing while the display may sleep; idle Armada takes no assertion. */
function createCallActivity({ powerSaveBlocker, platform = process.platform }) {
  let blocker = null;
  const setActive = (active) => {
    if (platform !== "darwin") return;
    if (active === true) {
      if (blocker === null) blocker = powerSaveBlocker.start("prevent-app-suspension");
    } else if (blocker !== null) {
      const previous = blocker;
      blocker = null;
      powerSaveBlocker.stop(previous);
    }
  };
  const clear = () => setActive(false);
  const watch = (contents) => {
    const onNavigation = (event) => {
      if (event.isMainFrame && !event.isSameDocument) clear();
    };
    contents.on("did-start-navigation", onNavigation);
    contents.on("render-process-gone", clear);
    contents.once("destroyed", () => {
      clear();
      contents.off("did-start-navigation", onNavigation);
      contents.off("render-process-gone", clear);
    });
  };
  return { setActive, clear, watch };
}

module.exports = { configureCallScheduling, createCallActivity };
