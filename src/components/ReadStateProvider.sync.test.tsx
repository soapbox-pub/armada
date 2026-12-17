import { act, render } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReadStateMap } from "@/contexts/ReadStateContext";

const PUBKEY = "a".repeat(64);
const docs: Record<string, { readState: ReadStateMap } | null> = {};
const update = vi.fn((_patch: unknown) => Promise.resolve({}));
const updateRecent = vi.fn((_patch: unknown) => Promise.resolve({}));
/** Whether a stored doc comes with its signed event (the account's own copy). */
const withEvents = { on: true };

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: PUBKEY } }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useSettingsDoc", () => ({
  useSettingsDoc: (name: string) => ({
    doc: docs[name] ?? null,
    // A stored copy arrives as its event, signed by the derived settings key: this
    // device then knows the account's copy, which every publish waits for.
    event: docs[name] && withEvents.on ? { pubkey: "d".repeat(64) } : null,
    sources: [],
    isFetched: true,
    update: name === "read-state" ? update : updateRecent,
    hasNip44Support: true,
  }),
}));
vi.mock("@/hooks/useEncryptedSettings", () => ({ useEncryptedSettings: () => ({ doc: undefined }) }));

import { ReadStateProvider } from "@/components/ReadStateProvider";
import { useReadStateActions } from "@/hooks/useReadState";

let actions: ReturnType<typeof useReadStateActions> | undefined;
function Probe() {
  actions = useReadStateActions();
  return null;
}

function mount() {
  return render(
    <ReadStateProvider>
      <Probe />
    </ReadStateProvider>,
  );
}

const now = () => Math.floor(Date.now() / 1000);

describe("read-state publishing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    update.mockClear();
    updateRecent.mockClear();
    docs["read-state"] = { readState: { old: 100 } };
    docs["read-state-recent"] = { readState: {} };
    withEvents.on = true;
  });
  afterEach(() => {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it("publishes a pending read at once when the app goes to the background", () => {
    mount();
    const stamp = now() - 10;
    act(() => actions!.markRead("room", stamp));
    expect(updateRecent).not.toHaveBeenCalled();
    act(() => focusManager.setFocused(false));
    expect(updateRecent).toHaveBeenCalledTimes(1);
    expect(updateRecent).toHaveBeenCalledWith({ readState: { room: stamp } });
    // Nothing left for the debounce to send again.
    act(() => vi.advanceTimersByTime(10_000));
    expect(updateRecent).toHaveBeenCalledTimes(1);
  });

  it("publishes a pending read on pagehide", () => {
    mount();
    const stamp = now() - 10;
    act(() => actions!.markRead("room", stamp));
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(updateRecent).toHaveBeenCalledWith({ readState: { room: stamp } });
  });

  it("publishes reads a previous session kept locally but never sent", () => {
    const stamp = now() - 10;
    localStorage.setItem(`armada:read-state:${PUBKEY}`, JSON.stringify({ old: 100, room: stamp }));
    mount();
    act(() => vi.advanceTimersByTime(5_000));
    expect(updateRecent).toHaveBeenCalledWith({ readState: { room: stamp } });
  });

  it("publishes nothing at startup when the documents already hold every local read", () => {
    const stamp = now() - 10;
    docs["read-state-recent"] = { readState: { room: stamp } };
    localStorage.setItem(`armada:read-state:${PUBKEY}`, JSON.stringify({ old: 100, room: stamp }));
    mount();
    act(() => vi.advanceTimersByTime(5_000));
    expect(updateRecent).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("does not publish at startup over an empty read", () => {
    docs["read-state"] = null;
    docs["read-state-recent"] = null;
    localStorage.setItem(`armada:read-state:${PUBKEY}`, JSON.stringify({ room: now() - 10 }));
    mount();
    act(() => vi.advanceTimersByTime(5_000));
    expect(updateRecent).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("waits to publish old local reads until it knows the account's copy", () => {
    withEvents.on = false;
    localStorage.setItem(`armada:read-state:${PUBKEY}`, JSON.stringify({ old: 100, room: now() - 10 }));
    mount();
    act(() => vi.advanceTimersByTime(5_000));
    expect(updateRecent).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
