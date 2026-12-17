// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

describe("installTouchDragGuard", () => {
  function dragStart(target: EventTarget): Event {
    const e = new Event("dragstart", { bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  }

  async function install(native: boolean, coarse: boolean) {
    vi.resetModules();
    const mql = { matches: coarse } as MediaQueryList;
    vi.spyOn(window, "matchMedia").mockReturnValue(mql);
    const { installTouchDragGuard } = await import("./touchDragGuard");
    const listeners: EventListener[] = [];
    const add = vi.spyOn(window, "addEventListener").mockImplementation(((type: string, l: EventListener) => {
      if (type === "dragstart") listeners.push(l);
    }) as typeof window.addEventListener);
    installTouchDragGuard(native);
    installTouchDragGuard(native);
    add.mockRestore();
    return { listeners, mql };
  }

  it("cancels a drag from an image in the native app", async () => {
    const { listeners } = await install(true, false);
    expect(listeners).toHaveLength(1);
    const img = document.createElement("img");
    document.body.append(img);
    img.addEventListener("dragstart", listeners[0]);
    expect(dragStart(img).defaultPrevented).toBe(true);
  });

  it("cancels on a coarse pointer and follows the pointer as it changes", async () => {
    const { listeners, mql } = await install(false, true);
    const a = document.createElement("a");
    a.addEventListener("dragstart", listeners[0]);
    expect(dragStart(a).defaultPrevented).toBe(true);
    (mql as { matches: boolean }).matches = false;
    expect(dragStart(a).defaultPrevented).toBe(false);
  });

  it("leaves desktop mouse drags alone", async () => {
    const { listeners } = await install(false, false);
    const img = document.createElement("img");
    img.addEventListener("dragstart", listeners[0]);
    expect(dragStart(img).defaultPrevented).toBe(false);
  });
});
