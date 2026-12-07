// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  prove: vi.fn<() => Promise<"complete" | "unknown">>(),
  refetch: vi.fn<() => Promise<void>>(),
  config: { automaticSettingsSync: true } as { automaticSettingsSync: boolean },
}));

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ refetchQueries: h.refetch }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: h.config }) }));
vi.mock("@/hooks/useEventStore", () => ({ useEventStore: () => Promise.resolve({}) }));
vi.mock("@/contexts/AppContext", () => ({ selfStateRelays: () => ["wss://one.example"] }));
vi.mock("@/lib/settingsReadProof", () => ({ proveSettingsRead: h.prove }));
vi.mock("@/hooks/useSettingsKeys", () => ({
  useSettingsKeys: () => ({ keys: { keyring: null, previous: [] }, isFetched: true, ensure: vi.fn() }),
}));

const { useSettingsReadProof } = await import("./useSettingsReadProof");
const { _resetSettingsReadAuthorityForTests, settingsReadComplete } = await import("@/lib/settingsReadAuthority");

const PK = "a".repeat(64);

describe("useSettingsReadProof", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    _resetSettingsReadAuthorityForTests();
    h.prove.mockReset();
    h.refetch.mockReset().mockResolvedValue(undefined);
    h.config = { automaticSettingsSync: true };
  });
  afterEach(() => vi.useRealTimers());

  it("retries until every account relay has answered, applying what it stored before recording the proof", async () => {
    h.prove.mockResolvedValueOnce("unknown").mockResolvedValueOnce("complete");
    let refetched = false;
    h.refetch.mockImplementation(async () => {
      // The proof is recorded only after this: a publish must not beat the apply.
      expect(settingsReadComplete(PK)).toBe(false);
      refetched = true;
    });
    renderHook(() => useSettingsReadProof());

    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.prove).toHaveBeenCalledTimes(1);
    expect(settingsReadComplete(PK)).toBe(false);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.prove).toHaveBeenCalledTimes(2);
    expect(refetched).toBe(true);
    expect(h.refetch).toHaveBeenCalledWith({ queryKey: ["settings-doc"] });
    expect(settingsReadComplete(PK)).toBe(true);
  });

  it("does nothing for an account already proven, or with settings sync off", async () => {
    localStorage.setItem(`armada:settings-read-complete:v1:${PK}`, "1");
    const { unmount } = renderHook(() => useSettingsReadProof());
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    unmount();

    localStorage.clear();
    _resetSettingsReadAuthorityForTests();
    h.config = { automaticSettingsSync: false };
    renderHook(() => useSettingsReadProof());
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(h.prove).not.toHaveBeenCalled();
  });
});
