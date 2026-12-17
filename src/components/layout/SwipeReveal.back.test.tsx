/**
 * Android back on a drill-down screen: the chat reveals its list, and the list goes
 * to `onBackFromList` (Messages, from a community) before it leaves the app.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backListeners: Array<() => void> = [];
const minimizeApp = vi.fn(() => Promise.resolve());

vi.mock("@capacitor/core", async (orig) => {
  const actual = await orig<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, isNativePlatform: () => true, getPlatform: () => "android" },
  };
});
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: (event: string, fn: () => void) => {
      if (event === "backButton") backListeners.push(fn);
      return Promise.resolve({ remove: () => undefined });
    },
    minimizeApp: () => minimizeApp(),
  },
}));

import { SwipeReveal } from "@/components/layout/SwipeReveal";
import { AppContext, defaultConfig, type AppContextType } from "@/contexts/AppContext";

function pressBack() {
  act(() => {
    for (const fn of backListeners) fn();
  });
}

/** A phone: a coarse pointer on a narrow screen, which is where the list drills down. */
function phoneMedia() {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("pointer: coarse") || query.includes("max-width: 899px"),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function renderScreen(props: { open: boolean; onBackFromList?: () => void; backLeavesApp?: boolean }) {
  const onReveal = vi.fn();
  const onClose = vi.fn();
  const context = {
    config: { ...defaultConfig, androidBackLeavesApp: props.backLeavesApp ?? true },
  } as unknown as AppContextType;
  render(
    <AppContext.Provider value={context}>
      <SwipeReveal
        open={props.open}
        onReveal={onReveal}
        onClose={onClose}
        onBackFromList={props.onBackFromList}
        underlay={<div>list</div>}
      >
        <div>chat</div>
      </SwipeReveal>
    </AppContext.Provider>,
  );
  return { onReveal, onClose };
}

beforeEach(() => {
  phoneMedia();
  minimizeApp.mockClear();
});

describe("SwipeReveal Android back", () => {
  it("reveals the list from the chat", async () => {
    const onBackFromList = vi.fn();
    const { onReveal } = renderScreen({ open: false, onBackFromList });
    pressBack();
    // The reveal commits after its settle frames.
    await vi.waitFor(() => expect(onReveal).toHaveBeenCalledTimes(1));
    expect(onBackFromList).not.toHaveBeenCalled();
    expect(minimizeApp).not.toHaveBeenCalled();
  });

  it("goes to Messages from a community's list rather than leaving the app", () => {
    const onBackFromList = vi.fn();
    renderScreen({ open: true, onBackFromList });
    pressBack();
    expect(onBackFromList).toHaveBeenCalledTimes(1);
    expect(minimizeApp).not.toHaveBeenCalled();
  });

  it("leaves the app from a root screen's list", () => {
    renderScreen({ open: true });
    pressBack();
    expect(minimizeApp).toHaveBeenCalledTimes(1);
  });

  it("keeps switching between list and chat when back is set not to leave the app", async () => {
    const onBackFromList = vi.fn();
    const { onClose } = renderScreen({ open: true, onBackFromList, backLeavesApp: false });
    pressBack();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onBackFromList).not.toHaveBeenCalled();
    expect(minimizeApp).not.toHaveBeenCalled();
  });
});
