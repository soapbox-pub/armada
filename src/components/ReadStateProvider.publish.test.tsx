import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  update: vi.fn(),
  updateRecent: vi.fn(),
  docs: {} as Record<string, { doc: unknown; event: unknown } | undefined>,
}));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: { automaticSettingsSync: true } }) }));
vi.mock("@/hooks/useSettingsDoc", () => ({
  useSettingsDoc: (name: string) => ({
    doc: h.docs[name]?.doc ?? null,
    event: h.docs[name]?.event ?? null,
    sources: [],
    isFetched: true,
    update: name === "read-state" ? h.update : h.updateRecent,
    hasNip44Support: true,
  }),
}));
vi.mock("@/hooks/useEncryptedSettings", () => ({ useEncryptedSettings: () => ({ doc: undefined }) }));

import { ReadStateProvider } from "@/components/ReadStateProvider";
import { useReadStateActions } from "@/hooks/useReadState";
import { _resetSettingsReadAuthorityForTests, markSettingsReadComplete } from "@/lib/settingsReadAuthority";

const PK = "a".repeat(64);
const DERIVED = "d".repeat(64);

function mount() {
  let actions: ReturnType<typeof useReadStateActions> | undefined;
  function Reader() {
    actions = useReadStateActions();
    return null;
  }
  const view = render(
    <ReadStateProvider>
      <Reader />
    </ReadStateProvider>,
  );
  return { view, markRead: (key: string, ts: number) => act(() => actions!.markRead(key, ts)) };
}

describe("publishing the read state", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    _resetSettingsReadAuthorityForTests();
    h.update.mockReset().mockResolvedValue({});
    h.updateRecent.mockReset().mockResolvedValue({});
    h.docs = {};
  });
  afterEach(() => vi.useRealTimers());

  it("holds a fresh device's reads until a complete read proves what the account has", async () => {
    // Nothing on disk yet: the account's documents may still be on their way.
    const { markRead } = mount();
    markRead("c2:room", 100);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(h.updateRecent).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();

    act(() => markSettingsReadComplete(PK));
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(h.updateRecent).toHaveBeenCalledWith({ readState: { "c2:room": 100 } });
  });

  it("publishes once it has absorbed the account's own copy of both documents", async () => {
    h.docs["read-state"] = { doc: { readState: { "c2:old": 50 } }, event: { id: "base", created_at: 1, pubkey: DERIVED } };
    h.docs["read-state-recent"] = { doc: { readState: {} }, event: { id: "recent", created_at: 2, pubkey: DERIVED } };
    const { markRead } = mount();
    markRead("c2:room", 100);
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(h.updateRecent).toHaveBeenCalledWith({ readState: { "c2:room": 100 } });
  });

  it("publishes for an account that has a delta but no base yet, without waiting on the complete read", async () => {
    // No rollover has written the base; a dead account relay may keep the read from ever completing.
    h.docs["read-state-recent"] = { doc: { readState: { "c2:other": 70 } }, event: { id: "recent", created_at: 2, pubkey: DERIVED } };
    const { markRead } = mount();
    markRead("c2:room", 100);
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(h.updateRecent).toHaveBeenCalledWith({ readState: { "c2:other": 70, "c2:room": 100 } });
  });

  it("does not take an account-signed legacy copy for the account's own", async () => {
    // An older build's copy: one under the root may not have been read yet.
    h.docs["read-state"] = { doc: { readState: { "c2:old": 50 } }, event: { id: "legacy", created_at: 1, pubkey: PK } };
    const { markRead } = mount();
    markRead("c2:room", 100);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(h.updateRecent).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("publishes within the deadline while reads keep coming faster than the quiet window", async () => {
    h.docs["read-state-recent"] = { doc: { readState: {} }, event: { id: "recent", created_at: 2, pubkey: DERIVED } };
    const { markRead } = mount();
    // An open busy channel stamping each incoming message, every 800ms.
    for (let i = 0; i < 5; i++) {
      markRead("c2:room", 100 + i);
      await act(() => vi.advanceTimersByTimeAsync(800));
    }
    expect(h.updateRecent).toHaveBeenCalledTimes(1);
    expect(h.updateRecent.mock.calls[0][0].readState["c2:room"]).toBeGreaterThanOrEqual(104);
  });

  it("publishes a busy open channel's reads at most every 15s", async () => {
    h.docs["read-state-recent"] = { doc: { readState: {} }, event: { id: "recent", created_at: 2, pubkey: DERIVED } };
    const { markRead } = mount();
    // A message a second for a minute: each one stamped.
    for (let i = 0; i < 60; i++) {
      markRead("c2:room", 100 + i);
      await act(() => vi.advanceTimersByTimeAsync(1000));
    }
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(h.updateRecent.mock.calls.length).toBeLessThanOrEqual(5);
    expect(h.updateRecent.mock.calls.at(-1)![0].readState["c2:room"]).toBe(159);
  });

  it("publishes a hidden window's reads at once, even inside the gap", async () => {
    h.docs["read-state-recent"] = { doc: { readState: {} }, event: { id: "recent", created_at: 2, pubkey: DERIVED } };
    const { markRead } = mount();
    markRead("c2:room", 100);
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(h.updateRecent).toHaveBeenCalledTimes(1);
    markRead("c2:room", 101);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(h.updateRecent).toHaveBeenLastCalledWith({ readState: { "c2:room": 101 } });
    visibility.mockRestore();
  });

  it("publishes at once when the window is hidden", async () => {
    h.docs["read-state-recent"] = { doc: { readState: {} }, event: { id: "recent", created_at: 2, pubkey: DERIVED } };
    const { markRead } = mount();
    markRead("c2:room", 100);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(h.updateRecent).toHaveBeenCalledWith({ readState: { "c2:room": 100 } });
    visibility.mockRestore();
  });
});
