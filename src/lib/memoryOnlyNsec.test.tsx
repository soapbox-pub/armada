import { NLogin, NostrLoginProvider, useNostrLogin } from "@nostrify/react/login";
import { act, render, waitFor } from "@testing-library/react";
import { generateSecretKey, nip19 } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NSEC_MEMORY_ONLY_KEY,
  isNsecMemoryOnly,
  persistableLogins,
  setNsecMemoryOnly,
} from "@/lib/memoryOnlyNsec";
import { nativeSignerConfig } from "@/lib/nativeNotifications";
import { secureStorage } from "@/lib/secureStorage";

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    getPlatform: () => "web",
    isPluginAvailable: () => false,
    isNativePlatform: () => false,
  },
  registerPlugin: () => ({}),
}));

const KEY = "armada:login";
const NSEC = { id: "nsec:a", type: "nsec", pubkey: "a".repeat(64), createdAt: "", data: { nsec: "nsec1test" } };
const BUNKER = { id: "bunker:b", type: "bunker", pubkey: "b".repeat(64), createdAt: "", data: {} };

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  setNsecMemoryOnly(false);
  localStorage.clear();
});

describe("persistableLogins", () => {
  it("passes everything through when the option is off", () => {
    const value = JSON.stringify([NSEC, BUNKER]);
    expect(persistableLogins(value, false)).toBe(value);
  });

  it("drops nsec logins and keeps the rest", () => {
    expect(persistableLogins(JSON.stringify([NSEC, BUNKER]), true)).toBe(JSON.stringify([BUNKER]));
  });

  it("asks for deletion when only nsec logins remain", () => {
    expect(persistableLogins(JSON.stringify([NSEC]), true)).toBeNull();
  });

  it("leaves an empty list and non-lists alone", () => {
    expect(persistableLogins("[]", true)).toBe("[]");
    expect(persistableLogins("not json", true)).toBe("not json");
  });
});

describe("the option", () => {
  it("is off by default and persists per device", () => {
    expect(isNsecMemoryOnly()).toBe(false);
    setNsecMemoryOnly(true);
    expect(localStorage.getItem(NSEC_MEMORY_ONLY_KEY)).toBe("1");
    setNsecMemoryOnly(false);
    expect(localStorage.getItem(NSEC_MEMORY_ONLY_KEY)).toBeNull();
  });
});

describe("secureStorage with memory-only nsecs", () => {
  it("deletes the login key instead of writing an nsec", async () => {
    localStorage.setItem(KEY, JSON.stringify([NSEC]));
    setNsecMemoryOnly(true);
    await secureStorage.setItem(KEY, JSON.stringify([NSEC]));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("still persists other login types", async () => {
    setNsecMemoryOnly(true);
    await secureStorage.setItem(KEY, JSON.stringify([NSEC, BUNKER]));
    expect(localStorage.getItem(KEY)).toBe(JSON.stringify([BUNKER]));
  });

  it("filters only the login list", async () => {
    setNsecMemoryOnly(true);
    await secureStorage.setItem("armada:other", JSON.stringify([NSEC]));
    expect(localStorage.getItem("armada:other")).toBe(JSON.stringify([NSEC]));
  });
});

/** Exposes the provider's live state, which is what every signer is built from. */
function Probe({ onLogins }: { onLogins: (api: ReturnType<typeof useNostrLogin>) => void }) {
  onLogins(useNostrLogin());
  return null;
}

async function mountProvider() {
  let api: ReturnType<typeof useNostrLogin> | undefined;
  const view = render(
    <NostrLoginProvider storageKey={KEY} storage={secureStorage}>
      <Probe onLogins={(a) => { api = a; }} />
    </NostrLoginProvider>,
  );
  await waitFor(() => expect(api).toBeDefined());
  return { view, get: () => api! };
}

describe("an nsec login with the option on", () => {
  it("is active in memory, absent from storage, and gone after a reload", async () => {
    setNsecMemoryOnly(true);
    const nsec = nip19.nsecEncode(generateSecretKey());
    const first = await mountProvider();

    act(() => first.get().addLogin(NLogin.fromNsec(nsec)));
    await waitFor(() => expect(first.get().logins).toHaveLength(1));
    expect(first.get().logins[0]).toMatchObject({ type: "nsec", data: { nsec } });
    // The provider's write effect has run; nothing of the key reached storage.
    await act(async () => {});
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain(nsec);

    first.view.unmount();
    const second = await mountProvider();
    expect(second.get().logins).toEqual([]);
  });

  it("is stored as before with the option off", async () => {
    const nsec = nip19.nsecEncode(generateSecretKey());
    const first = await mountProvider();
    act(() => first.get().addLogin(NLogin.fromNsec(nsec)));
    await waitFor(() => expect(localStorage.getItem(KEY)).toContain(nsec));

    first.view.unmount();
    const second = await mountProvider();
    expect(second.get().logins[0]).toMatchObject({ type: "nsec", data: { nsec } });
  });
});

describe("the Android service's signer", () => {
  const nsec = { type: "nsec", data: { nsec: nip19.nsecEncode(generateSecretKey()) } };

  it("is the key with the option off", () => {
    expect(nativeSignerConfig(nsec, false)?.type).toBe("key");
  });

  it("replaces a stored key with none with the option on, rather than being left out", () => {
    expect(nativeSignerConfig(nsec, true)).toEqual({ type: "none" });
  });

  it("is unchanged for other logins", () => {
    expect(nativeSignerConfig({ type: "x-android-signer", data: { packageName: "com.greenart7c3.nostrsigner" } }, true))
      .toEqual({ type: "amber", packageName: "com.greenart7c3.nostrsigner" });
  });
});
