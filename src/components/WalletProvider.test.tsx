import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import WalletProvider from "@/components/WalletProvider";
import { useWallet } from "@/hooks/useWallet";
import { clearWalletStorageMemory, type NWCConnection } from "@/lib/walletStorage";

const user = vi.hoisted(() => ({ pubkey: "a".repeat(64) }));
const keystore = vi.hoisted(() => ({ entries: new Map<string, string>(), release: undefined as (() => void) | undefined }));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: user.pubkey } }) }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    get: vi.fn(async ({ key }: { key: string }) => {
      // Held until released, as a slow keystore is.
      await new Promise<void>((resolve) => (keystore.release = resolve));
      const value = keystore.entries.get(key);
      if (value === undefined) throw new Error("absent");
      return { value };
    }),
    set: vi.fn(async ({ key, value }: { key: string; value: string }) => void keystore.entries.set(key, value)),
    remove: vi.fn(async ({ key }: { key: string }) => void keystore.entries.delete(key)),
  },
}));

const A = "a".repeat(64);
const URI = `nostr+walletconnect://${"b".repeat(64)}?secret=${"c".repeat(64)}`;
const CONNECTION: NWCConnection[] = [{ connectionString: URI, alias: "Alby Hub", addedAt: 1 }];

const wrapper = ({ children }: { children: ReactNode }) => createElement(WalletProvider, null, children);

beforeEach(() => {
  keystore.entries.clear();
  localStorage.clear();
  clearWalletStorageMemory();
});

describe("WalletProvider on Capacitor", () => {
  it("shows the keystore's connections once read, and changes nothing before", async () => {
    keystore.entries.set(`armada:nwc:${A}`, JSON.stringify({ connections: CONNECTION, active: URI }));
    const { result } = renderHook(() => useWallet(), { wrapper });

    expect(result.current.connections).toEqual([]);
    // A removal before the read would otherwise write over connections not yet seen.
    act(() => result.current.removeConnection(URI));
    await waitFor(() => expect(keystore.release).toBeDefined());
    act(() => keystore.release!());

    await waitFor(() => expect(result.current.connections).toEqual(CONNECTION));
    expect(result.current.activeConnection).toEqual(CONNECTION[0]);
    expect(JSON.parse(keystore.entries.get(`armada:nwc:${A}`)!).connections).toEqual(CONNECTION);
  });
});
