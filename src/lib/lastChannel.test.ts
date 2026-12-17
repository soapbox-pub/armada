// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setActivePubkey } from "@/lib/activeAccount";
import {
  _resetLastChannelsForTests,
  getLastChannels,
  LAST_CHANNEL_SETTLE_MS,
  lastViewWasAllPane,
  rememberAllPane,
  rememberLastChannel,
  useRememberLastChannel,
} from "@/lib/lastChannel";

describe("lastChannel", () => {
  afterEach(() => {
    _resetLastChannelsForTests();
    setActivePubkey(null);
    localStorage.clear();
    vi.useRealTimers();
  });

  it("remembers per account, keeps the map's identity until it changes, and persists", () => {
    setActivePubkey("a".repeat(64));
    rememberLastChannel("c:one", "ch1");
    const first = getLastChannels();
    rememberLastChannel("c:one", "ch1");
    expect(getLastChannels()).toBe(first);
    rememberLastChannel("wss://relay.test", "group");
    expect(getLastChannels()).toEqual({ "c:one": "ch1", "wss://relay.test": "group" });

    setActivePubkey("b".repeat(64));
    expect(getLastChannels()).toEqual({});

    _resetLastChannelsForTests();
    setActivePubkey("a".repeat(64));
    expect(getLastChannels()).toEqual({ "c:one": "ch1", "wss://relay.test": "group" });
  });

  it("reads an unreadable entry as nothing remembered", () => {
    setActivePubkey("c".repeat(64));
    localStorage.setItem(`armada:last-channel:${"c".repeat(64)}`, "{not json");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(getLastChannels()).toEqual({});
  });

  it("remembers leaving a community on All messages across a restart, beside its channel", () => {
    setActivePubkey("e".repeat(64));
    rememberLastChannel("c2:one", "ch1");
    rememberAllPane("c2:one", true);
    const marked = getLastChannels();
    rememberAllPane("c2:one", true);
    expect(getLastChannels()).toBe(marked);

    _resetLastChannelsForTests();
    expect(lastViewWasAllPane("c2:one")).toBe(true);
    expect(lastViewWasAllPane("c2:two")).toBe(false);
    expect(getLastChannels()["c2:one"]).toBe("ch1");

    rememberAllPane("c2:one", false);
    _resetLastChannelsForTests();
    expect(lastViewWasAllPane("c2:one")).toBe(false);
    expect(getLastChannels()).toEqual({ "c2:one": "ch1" });
  });

  describe("useRememberLastChannel", () => {
    const stored = () => JSON.parse(localStorage.getItem(`armada:last-channel:${"d".repeat(64)}`) ?? "{}");

    it("writes once the channel has settled, and not for one passed through", () => {
      vi.useFakeTimers();
      setActivePubkey("d".repeat(64));
      const { rerender } = renderHook(({ channel }) => useRememberLastChannel("c2:one", channel), {
        initialProps: { channel: "ch1" },
      });
      act(() => vi.advanceTimersByTime(LAST_CHANNEL_SETTLE_MS - 1));
      rerender({ channel: "ch2" });
      act(() => vi.advanceTimersByTime(LAST_CHANNEL_SETTLE_MS - 1));
      expect(stored()).toEqual({});
      act(() => vi.advanceTimersByTime(1));
      expect(stored()).toEqual({ "c2:one": "ch2" });
    });

    it("flushes the pending write when the page is hidden or unloaded", () => {
      vi.useFakeTimers();
      setActivePubkey("d".repeat(64));
      const { rerender } = renderHook(({ channel }) => useRememberLastChannel("c2:one", channel), {
        initialProps: { channel: "ch1" },
      });
      act(() => window.dispatchEvent(new Event("pagehide")));
      expect(stored()).toEqual({ "c2:one": "ch1" });

      rerender({ channel: "ch2" });
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      visibility.mockRestore();
      expect(stored()).toEqual({ "c2:one": "ch2" });
    });

    it("flushes on leaving the community and on unmount", () => {
      setActivePubkey("d".repeat(64));
      const { rerender, unmount } = renderHook(({ scope, channel }) => useRememberLastChannel(scope, channel), {
        initialProps: { scope: "c2:one", channel: "ch1" },
      });
      rerender({ scope: "c2:two", channel: "ch9" });
      expect(stored()).toEqual({ "c2:one": "ch1" });
      unmount();
      expect(stored()).toEqual({ "c2:one": "ch1", "c2:two": "ch9" });
    });

    it("drops a cancelled write for good: neither its timer, a flush nor unmount stores it", () => {
      vi.useFakeTimers();
      setActivePubkey("d".repeat(64));
      const { result, unmount } = renderHook(() => useRememberLastChannel("c2:one", "ch1"));
      act(() => {
        result.current();
        rememberLastChannel("c2:one", "");
      });
      act(() => vi.advanceTimersByTime(LAST_CHANNEL_SETTLE_MS));
      act(() => window.dispatchEvent(new Event("pagehide")));
      unmount();
      expect(stored()).toEqual({ "c2:one": "" });
    });
  });
});
