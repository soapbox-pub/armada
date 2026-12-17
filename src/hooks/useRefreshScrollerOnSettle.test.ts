// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { refreshNativeScroller, useRefreshScrollerOnSettle } from "./useRefreshScrollerOnSettle";

function setup() {
  const slide = document.createElement("div");
  const scroller = document.createElement("div");
  const content = document.createElement("div");
  scroller.appendChild(content);
  slide.appendChild(scroller);
  document.body.appendChild(slide);
  const size = { scrollHeight: 300, clientHeight: 600 };
  Object.defineProperty(scroller, "scrollHeight", { get: () => size.scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { get: () => size.clientHeight });
  return { slide, scroller, content, size, ref: { current: scroller } };
}

function transitionEnd(target: Element) {
  target.dispatchEvent(new Event("transitionend", { bubbles: true }));
}

describe("refreshNativeScroller", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("hides overflow for a rendered frame, then restores it", () => {
    const { scroller } = setup();
    scroller.style.overflowY = "auto";
    refreshNativeScroller(scroller);
    expect(scroller.style.overflowY).toBe("hidden");
    vi.advanceTimersToNextFrame();
    expect(scroller.style.overflowY).toBe("hidden");
    vi.advanceTimersToNextFrame();
    expect(scroller.style.overflowY).toBe("auto");
  });

  it("keeps a scroll made meanwhile, and puts back only a reset one", () => {
    const { scroller } = setup();
    scroller.scrollTop = 120;
    refreshNativeScroller(scroller);
    scroller.scrollTop = 500;
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
    expect(scroller.scrollTop).toBe(500);

    refreshNativeScroller(scroller);
    scroller.scrollTop = 0;
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
    expect(scroller.scrollTop).toBe(500);
  });

  it("restores at once when undone", () => {
    const { scroller } = setup();
    refreshNativeScroller(scroller)();
    expect(scroller.style.overflowY).toBe("");
  });
});

describe("useRefreshScrollerOnSettle", () => {
  let resize: (() => void) | undefined;
  beforeEach(() => {
    vi.useFakeTimers();
    resize = undefined;
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { resize = cb; }
      observe() {}
      disconnect() {}
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("refreshes once an ancestor's transition ends, ignoring transitions inside the scroller", () => {
    const { slide, scroller, content, ref } = setup();
    renderHook(() => useRefreshScrollerOnSettle(ref, true, true));
    act(() => transitionEnd(content));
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

  it("refreshes when content that fit starts to overflow, as replies loading after open do", () => {
    const { scroller, size, ref } = setup();
    renderHook(() => useRefreshScrollerOnSettle(ref, true, true));
    act(() => vi.advanceTimersByTime(400));
    act(() => vi.advanceTimersByTime(100));
    expect(scroller.style.overflowY).toBe("");
    act(() => resize!());
    expect(scroller.style.overflowY).toBe("");
    size.scrollHeight = 2400;
    act(() => resize!());
    expect(scroller.style.overflowY).toBe("hidden");
    act(() => vi.advanceTimersByTime(100));
    // Growing further while already overflowing needs no rebuild.
    size.scrollHeight = 3000;
    act(() => resize!());
    expect(scroller.style.overflowY).toBe("");
  });

  it("does nothing while inactive or off iOS", () => {
    const { slide, scroller, size, ref } = setup();
    renderHook(() => useRefreshScrollerOnSettle(ref, false, true));
    renderHook(() => useRefreshScrollerOnSettle(ref, true, false));
    act(() => transitionEnd(slide));
    size.scrollHeight = 2400;
    act(() => resize?.());
    act(() => vi.advanceTimersByTime(1000));
    expect(scroller.style.overflowY).toBe("");
  });
});
