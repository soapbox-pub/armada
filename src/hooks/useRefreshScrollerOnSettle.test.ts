// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { refreshNativeScroller, useRefreshScrollerOnSettle } from "./useRefreshScrollerOnSettle";

function setup() {
  const slide = document.createElement("div");
  const scroller = document.createElement("div");
  const row = document.createElement("div");
  scroller.appendChild(row);
  slide.appendChild(scroller);
  document.body.appendChild(slide);
  return { slide, scroller, row, ref: { current: scroller } };
}

function transitionEnd(target: Element) {
  const e = new Event("transitionend", { bubbles: true });
  target.dispatchEvent(e);
}

describe("refreshNativeScroller", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("hides overflow for a rendered frame, then restores it and the offset", () => {
    const { scroller } = setup();
    scroller.style.overflowY = "auto";
    scroller.scrollTop = 120;
    refreshNativeScroller(scroller);
    expect(scroller.style.overflowY).toBe("hidden");
    vi.advanceTimersToNextFrame();
    expect(scroller.style.overflowY).toBe("hidden");
    vi.advanceTimersToNextFrame();
    expect(scroller.style.overflowY).toBe("auto");
    expect(scroller.scrollTop).toBe(120);
  });

  it("restores at once when undone", () => {
    const { scroller } = setup();
    const undo = refreshNativeScroller(scroller);
    undo();
    expect(scroller.style.overflowY).toBe("");
  });
});

describe("useRefreshScrollerOnSettle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("refreshes once an ancestor's transition ends, ignoring transitions inside the scroller", () => {
    const { slide, scroller, row, ref } = setup();
    renderHook(() => useRefreshScrollerOnSettle(ref, true, true));
    act(() => transitionEnd(row));
    expect(scroller.style.overflowY).toBe("");
    act(() => transitionEnd(slide));
    expect(scroller.style.overflowY).toBe("hidden");
  });

  it("refreshes after a fallback when no transition fires", () => {
    const { scroller, ref } = setup();
    renderHook(() => useRefreshScrollerOnSettle(ref, true, true));
    act(() => vi.advanceTimersByTime(400));
    expect(scroller.style.overflowY).toBe("hidden");
  });

  it("does nothing while inactive or off iOS", () => {
    const { slide, scroller, ref } = setup();
    renderHook(() => useRefreshScrollerOnSettle(ref, false, true));
    renderHook(() => useRefreshScrollerOnSettle(ref, true, false));
    act(() => transitionEnd(slide));
    act(() => vi.advanceTimersByTime(1000));
    expect(scroller.style.overflowY).toBe("");
  });
});
