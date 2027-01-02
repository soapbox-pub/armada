import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TimeAgo } from "@/components/TimeAgo";

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("TimeAgo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  });
  afterEach(() => {
    setHidden(false);
    vi.useRealTimers();
  });

  const nowSec = () => Math.floor(Date.now() / 1000);

  it("moves on while the page is open", () => {
    const { container } = render(<TimeAgo timestamp={nowSec()} />);
    expect(container.textContent).toBe("now");
    act(() => { vi.advanceTimersByTime(3 * 60_000); });
    expect(container.textContent).toBe("3m");
  });

  it("catches up at once when the page is shown again", () => {
    const { container } = render(<TimeAgo timestamp={nowSec()} />);
    act(() => setHidden(true));
    // A hidden page's timers don't run; only the clock moves.
    vi.setSystemTime(Date.now() + 3 * 3600_000);
    expect(container.textContent).toBe("now");
    act(() => setHidden(false));
    expect(container.textContent).toBe("3h");
  });

  it("stops ticking once nothing is mounted", () => {
    const { unmount } = render(<TimeAgo timestamp={nowSec()} />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
