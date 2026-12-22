import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const ALICE = "a".repeat(64);
const MALLORY = "b".repeat(64);

vi.mock("@/lib/nip05Lookup", () => ({
  lookupNip05: async (address: { name: string }) =>
    address.name === "offline" ? { status: "unreachable" } : { status: "found", pubkey: ALICE },
}));

const { useVerifiedNip05 } = await import("@/hooks/useNip05Resolve");

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe("useVerifiedNip05", () => {
  it("shows the identifier once its domain confirms it for this pubkey", async () => {
    const { result } = renderHook(() => useVerifiedNip05(ALICE, "alice@example.com"), { wrapper });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toBe("alice@example.com"));
  });

  it("never shows one the domain gives to another pubkey, or couldn't be asked about", async () => {
    const claimed = renderHook(() => useVerifiedNip05(MALLORY, "alice@example.com"), { wrapper });
    const offline = renderHook(() => useVerifiedNip05(ALICE, "offline@example.com"), { wrapper });
    await new Promise((r) => setTimeout(r, 20));
    expect(claimed.result.current).toBeUndefined();
    expect(offline.result.current).toBeUndefined();
  });
});
