import { afterEach, describe, expect, it, vi } from "vitest";

type Saver = typeof import("./dataSaver");

async function withNetwork(initial: boolean): Promise<{ saver: Saver; setMetered: (v: boolean) => void }> {
  let metered = initial;
  const listeners = new Set<() => void>();
  vi.resetModules();
  vi.doMock("@/lib/meteredNetwork", () => ({
    isMeteredNetwork: () => metered,
    onMeteredNetworkChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  }));
  const saver = await import("./dataSaver");
  return {
    saver,
    setMetered: (v) => {
      metered = v;
      for (const listener of [...listeners]) listener();
    },
  };
}

describe("dataSaver", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/meteredNetwork");
  });

  it("is off by default and on everywhere when always", async () => {
    const { saver } = await withNetwork(false);
    expect(saver.isDataSaving()).toBe(false);
    saver.setDataSaverMode("always");
    expect(saver.isDataSaving()).toBe(true);
    saver.setDataSaverMode("off");
    expect(saver.isDataSaving()).toBe(false);
  });

  it("follows the connection in metered mode and tells subscribers only when it flips", async () => {
    const { saver, setMetered } = await withNetwork(true);
    const listener = vi.fn();
    saver.onDataSavingChange(listener);
    saver.setDataSaverMode("metered");
    expect(saver.isDataSaving()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    setMetered(true);
    expect(listener).toHaveBeenCalledTimes(1);
    setMetered(false);
    expect(saver.isDataSaving()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    // Off stops following the connection.
    saver.setDataSaverMode("off");
    setMetered(true);
    expect(saver.isDataSaving()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
