// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearWalletStorage,
  clearWalletStorageMemory,
  loadWalletStorage,
  peekWalletStorage,
  writeWalletStorage,
  type NWCConnection,
} from "@/lib/walletStorage";

const platform = vi.hoisted(() => ({ native: true, desktop: false, safeStorage: true, decrypts: true }));
const keystore = vi.hoisted(() => ({ entries: new Map<string, string>(), failSet: false }));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => platform.native, getPlatform: () => (platform.native ? "android" : "web") },
}));

vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    get: vi.fn(async ({ key }: { key: string }) => {
      const value = keystore.entries.get(key);
      if (value === undefined) throw new Error("Item with given key does not exist");
      return { value };
    }),
    set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
      if (keystore.failSet) throw new Error("keystore unavailable");
      keystore.entries.set(key, value);
      return { value: true };
    }),
    remove: vi.fn(async ({ key }: { key: string }) => {
      if (!keystore.entries.delete(key)) throw new Error("Item with given key does not exist");
      return { value: true };
    }),
  },
}));

// The shell's safeStorage, as a reversible stand-in: never the plaintext in localStorage.
vi.mock("@/lib/desktop", () => ({
  isDesktop: () => platform.desktop,
  desktopEncryptSecret: async (plaintext: string) => (platform.safeStorage ? btoa(plaintext.split("").reverse().join("")) : null),
  desktopDecryptSecret: async (data: string) => (platform.decrypts ? atob(data).split("").reverse().join("") : null),
}));

const A = "a".repeat(64);
const URI = `nostr+walletconnect://${"b".repeat(64)}?relay=wss%3A%2F%2Frelay.example&secret=${"c".repeat(64)}`;
const CONNECTION: NWCConnection[] = [{ connectionString: URI, alias: "Alby Hub", addedAt: 1 }];

/** Whether the secret appears anywhere in localStorage. */
function inLocalStorage(secret: string): boolean {
  for (let i = 0; i < localStorage.length; i++) {
    if (localStorage.getItem(localStorage.key(i)!)?.includes(secret)) return true;
  }
  return false;
}

beforeEach(() => {
  platform.native = true;
  platform.desktop = false;
  platform.safeStorage = true;
  platform.decrypts = true;
  keystore.entries.clear();
  keystore.failSet = false;
  localStorage.clear();
  clearWalletStorageMemory();
});
afterEach(() => localStorage.clear());

describe("wallet connections on Capacitor", () => {
  it("moves an older build's localStorage copy into the keystore and deletes it", async () => {
    localStorage.setItem(`armada:nwc-connections:${A}`, JSON.stringify(CONNECTION));
    localStorage.setItem(`armada:nwc-active:${A}`, URI);

    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
    expect(localStorage.getItem(`armada:nwc-connections:${A}`)).toBeNull();
    expect(localStorage.getItem(`armada:nwc-active:${A}`)).toBeNull();
    expect(inLocalStorage("c".repeat(64))).toBe(false);

    // The next session reads it from the keystore alone.
    clearWalletStorageMemory();
    expect(peekWalletStorage(A)).toBeUndefined();
    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
  });

  it("leaves the localStorage copy in place when the keystore can't take it", async () => {
    keystore.failSet = true;
    localStorage.setItem(`armada:nwc-connections:${A}`, JSON.stringify(CONNECTION));

    expect((await loadWalletStorage(A)).connections).toEqual(CONNECTION);
    expect(localStorage.getItem(`armada:nwc-connections:${A}`)).not.toBeNull();
  });

  it("writes to the keystore, never localStorage, and answers from memory once read", async () => {
    expect(await loadWalletStorage(A)).toEqual({ connections: [], active: null });
    writeWalletStorage(A, CONNECTION, URI);
    expect(peekWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
    await vi.waitFor(() => expect(keystore.entries.size).toBe(1));
    expect(inLocalStorage("c".repeat(64))).toBe(false);

    clearWalletStorageMemory();
    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
  });

  it("reads behind a write still in flight", async () => {
    writeWalletStorage(A, CONNECTION, URI);
    clearWalletStorageMemory();
    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
  });

  it("removes an account's keystore entry and any localStorage copy", async () => {
    writeWalletStorage(A, CONNECTION, URI);
    localStorage.setItem(`armada:nwc-connections:${A}`, JSON.stringify(CONNECTION));
    await clearWalletStorage(A);

    expect(keystore.entries.size).toBe(0);
    expect(inLocalStorage("c".repeat(64))).toBe(false);
    expect(await loadWalletStorage(A)).toEqual({ connections: [], active: null });
  });
});

describe("wallet connections on the web", () => {
  it("stays in localStorage, read synchronously", async () => {
    platform.native = false;
    writeWalletStorage(A, CONNECTION, URI);
    expect(keystore.entries.size).toBe(0);
    expect(JSON.parse(localStorage.getItem(`armada:nwc-connections:${A}`)!)).toEqual(CONNECTION);
    expect(peekWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });

    await clearWalletStorage(A);
    expect(peekWalletStorage(A)).toEqual({ connections: [], active: null });
  });
});

describe("wallet connections on the desktop", () => {
  beforeEach(() => {
    platform.native = false;
    platform.desktop = true;
  });

  it("moves an older build's plaintext copy into a safeStorage envelope", async () => {
    localStorage.setItem(`armada:nwc-connections:${A}`, JSON.stringify(CONNECTION));
    localStorage.setItem(`armada:nwc-active:${A}`, URI);

    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
    expect(localStorage.getItem(`armada:nwc-connections:${A}`)).toBeNull();
    expect(localStorage.getItem(`armada:nwc-active:${A}`)).toBeNull();
    expect(JSON.parse(localStorage.getItem(`armada:nwc:${A}`)!)).toMatchObject({ v: 1, enc: "safeStorage" });
    expect(inLocalStorage("c".repeat(64))).toBe(false);

    clearWalletStorageMemory();
    expect(peekWalletStorage(A)).toBeUndefined();
    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
  });

  it("writes encrypted, never the URI in plaintext", async () => {
    expect(await loadWalletStorage(A)).toEqual({ connections: [], active: null });
    writeWalletStorage(A, CONNECTION, URI);
    expect(peekWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
    await vi.waitFor(() => expect(localStorage.getItem(`armada:nwc:${A}`)).not.toBeNull());
    expect(inLocalStorage("c".repeat(64))).toBe(false);

    clearWalletStorageMemory();
    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
  });

  it("keeps them in localStorage when the shell has no credential store", async () => {
    platform.safeStorage = false;
    writeWalletStorage(A, CONNECTION, URI);
    await vi.waitFor(() => expect(localStorage.getItem(`armada:nwc-connections:${A}`)).not.toBeNull());
    clearWalletStorageMemory();
    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
  });

  it("parks an envelope it can't decrypt instead of overwriting it", async () => {
    writeWalletStorage(A, CONNECTION, URI);
    await vi.waitFor(() => expect(localStorage.getItem(`armada:nwc:${A}`)).not.toBeNull());
    const envelope = localStorage.getItem(`armada:nwc:${A}`);
    clearWalletStorageMemory();
    platform.decrypts = false;

    expect(await loadWalletStorage(A)).toEqual({ connections: [], active: null });
    expect(localStorage.getItem(`armada:nwc:${A}-locked`)).toBe(envelope);
    writeWalletStorage(A, [], null);
    await vi.waitFor(() => expect(localStorage.getItem(`armada:nwc:${A}`)).not.toBeNull());
    expect(localStorage.getItem(`armada:nwc:${A}-locked`)).toBe(envelope);
  });

  it("reads a parked envelope once it decrypts", async () => {
    writeWalletStorage(A, CONNECTION, URI);
    await vi.waitFor(() => expect(localStorage.getItem(`armada:nwc:${A}`)).not.toBeNull());
    clearWalletStorageMemory();
    platform.decrypts = false;
    expect((await loadWalletStorage(A)).connections).toEqual([]);
    clearWalletStorageMemory();
    platform.decrypts = true;
    expect(await loadWalletStorage(A)).toEqual({ connections: CONNECTION, active: URI });
    expect(inLocalStorage(URI)).toBe(false);
  });

  it("removes the envelope and any parked copy", async () => {
    writeWalletStorage(A, CONNECTION, URI);
    localStorage.setItem(`armada:nwc:${A}-locked`, "x");
    await clearWalletStorage(A);
    expect(localStorage.getItem(`armada:nwc:${A}`)).toBeNull();
    expect(localStorage.getItem(`armada:nwc:${A}-locked`)).toBeNull();
    expect(await loadWalletStorage(A)).toEqual({ connections: [], active: null });
  });
});
