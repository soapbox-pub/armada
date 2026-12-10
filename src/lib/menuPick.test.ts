// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type React from "react";

import { MENU_PICK_CLICK_GRACE_MS, MENU_TAP_SLOP_PX, menuPickHandlers } from "./menuPick";

/** When the test presses end; a trailing click carries the same `timeStamp`. */
const RELEASE_AT = 1000;

function ev(init: Partial<React.PointerEvent>): React.PointerEvent {
  return { pointerId: 1, pointerType: "touch", clientX: 0, clientY: 0, button: 0, timeStamp: RELEASE_AT, preventDefault: vi.fn(), ...init } as unknown as React.PointerEvent;
}

describe("menuPickHandlers", () => {
  it("picks on mouse press and keeps focus", () => {
    const pick = vi.fn();
    const down = ev({ pointerType: "mouse" });
    menuPickHandlers(pick).onPointerDown(down);
    expect(pick).toHaveBeenCalledOnce();
    expect(down.preventDefault).toHaveBeenCalled();
  });

  it("ignores a secondary mouse press", () => {
    const pick = vi.fn();
    menuPickHandlers(pick).onPointerDown(ev({ pointerType: "mouse", button: 2 }));
    expect(pick).not.toHaveBeenCalled();
  });

  it("picks a touch on release, not on press", () => {
    const pick = vi.fn();
    const h = menuPickHandlers(pick);
    const down = ev({ clientX: 50, clientY: 50 });
    h.onPointerDown(down);
    expect(pick).not.toHaveBeenCalled();
    expect(down.preventDefault).toHaveBeenCalled();
    h.onPointerUp(ev({ clientX: 52, clientY: 53 }));
    expect(pick).toHaveBeenCalledOnce();
  });

  it("drops a touch that travelled (a scroll)", () => {
    const pick = vi.fn();
    const h = menuPickHandlers(pick);
    h.onPointerDown(ev({ clientY: 50 }));
    h.onPointerUp(ev({ clientY: 50 + MENU_TAP_SLOP_PX + 1 }));
    expect(pick).not.toHaveBeenCalled();
  });

  it("drops a touch the browser cancelled for panning", () => {
    const pick = vi.fn();
    const h = menuPickHandlers(pick);
    h.onPointerDown(ev({}));
    h.onPointerCancel(ev({}));
    h.onPointerUp(ev({}));
    expect(pick).not.toHaveBeenCalled();
  });

  it("does not pick on a release that began on another row", () => {
    const first = vi.fn();
    const second = vi.fn();
    menuPickHandlers(first).onPointerDown(ev({ pointerId: 7 }));
    menuPickHandlers(second).onPointerUp(ev({ pointerId: 8 }));
    expect(second).not.toHaveBeenCalled();
  });

  describe("the click that ends a picking press", () => {
    /** Dispatches a click on an element that took the menu's place; true if it got through. */
    function clickBeneath(detail = 1, timeStamp = RELEASE_AT): boolean {
      const img = document.createElement("img");
      document.body.appendChild(img);
      const opened = vi.fn();
      img.addEventListener("click", opened);
      const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail });
      Object.defineProperty(click, "timeStamp", { value: timeStamp });
      img.dispatchEvent(click);
      img.remove();
      return opened.mock.calls.length > 0;
    }

    function releaseMouse(timeStamp = RELEASE_AT) {
      const up = new Event("pointerup");
      Object.defineProperty(up, "timeStamp", { value: timeStamp });
      window.dispatchEvent(up);
    }

    it("is swallowed after a mouse pick, and only that one", () => {
      menuPickHandlers(vi.fn()).onPointerDown(ev({ pointerType: "mouse" }));
      releaseMouse();
      expect(clickBeneath()).toBe(false);
      expect(clickBeneath()).toBe(true);
    });

    it("is swallowed however long the mouse button is held", () => {
      menuPickHandlers(vi.fn()).onPointerDown(ev({ pointerType: "mouse", timeStamp: RELEASE_AT }));
      const up = RELEASE_AT + MENU_PICK_CLICK_GRACE_MS * 5;
      releaseMouse(up);
      expect(clickBeneath(1, up)).toBe(false);
    });

    it("is swallowed after a tap pick", () => {
      const h = menuPickHandlers(vi.fn());
      h.onPointerDown(ev({ pointerId: 3 }));
      h.onPointerUp(ev({ pointerId: 3 }));
      expect(clickBeneath()).toBe(false);
    });

    it("is swallowed when a busy page dispatches it long after the release", () => {
      vi.useFakeTimers();
      try {
        const h = menuPickHandlers(vi.fn());
        h.onPointerDown(ev({ pointerId: 6 }));
        h.onPointerUp(ev({ pointerId: 6 }));
        vi.advanceTimersByTime(MENU_PICK_CLICK_GRACE_MS * 5);
        expect(clickBeneath()).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("lets a later click through when the trailing one never came", () => {
      const h = menuPickHandlers(vi.fn());
      h.onPointerDown(ev({ pointerId: 4 }));
      h.onPointerUp(ev({ pointerId: 4 }));
      expect(clickBeneath(1, RELEASE_AT + MENU_PICK_CLICK_GRACE_MS + 1)).toBe(true);
      expect(clickBeneath()).toBe(true);
    });
    it("ends at the next press", () => {
      menuPickHandlers(vi.fn()).onPointerDown(ev({ pointerType: "mouse" }));
      window.dispatchEvent(new Event("pointerdown"));
      expect(clickBeneath()).toBe(true);
    });

    it("lets a keyboard click through", () => {
      menuPickHandlers(vi.fn()).onPointerDown(ev({ pointerType: "mouse" }));
      expect(clickBeneath(0)).toBe(true);
      expect(clickBeneath()).toBe(false);
    });

    it("is not armed by a scroll that picked nothing", () => {
      const h = menuPickHandlers(vi.fn());
      h.onPointerDown(ev({ pointerId: 5, clientY: 0 }));
      h.onPointerUp(ev({ pointerId: 5, clientY: MENU_TAP_SLOP_PX + 1 }));
      expect(clickBeneath()).toBe(true);
    });
  });
});
