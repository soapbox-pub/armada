/**
 * `AppProvider` reads a PER-ACCOUNT config blob.
 *
 * The helpers are pinned in `lib/activeAccount.test.ts`; what this covers is
 * the wiring, which is where the leak actually lived — one `storageKey` prop,
 * shared by every account on the device, holding the DM peer maps and the rail
 * arrangement.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AppProvider } from "@/components/AppProvider";
import { useAppContext } from "@/hooks/useAppContext";
import {
  APP_CONFIG_STORAGE_KEY,
  accountScopedKey,
  setActivePubkey,
  _resetActiveAccountForTests,
} from "@/lib/activeAccount";

const A = "a".repeat(64);
const B = "b".repeat(64);

function ShowConfig() {
  const { config } = useAppContext();
  return (
    <>
      <span data-testid="theme">{config.theme}</span>
      <span data-testid="started">{(config.startedDms ?? []).join(",")}</span>
      <span data-testid="rail">{JSON.stringify(config.railLayout)}</span>
      <span data-testid="width">{String(config.channelListWidth)}</span>
    </>
  );
}

const renderProvider = () =>
  render(
    <AppProvider storageKey={APP_CONFIG_STORAGE_KEY}>
      <ShowConfig />
    </AppProvider>,
  );

beforeEach(() => {
  localStorage.clear();
  _resetActiveAccountForTests();
});

afterEach(() => {
  localStorage.clear();
  _resetActiveAccountForTests();
});

describe("AppProvider config scoping", () => {
  it("reads the active account's blob", () => {
    localStorage.setItem(
      accountScopedKey(APP_CONFIG_STORAGE_KEY, A),
      JSON.stringify({ theme: "light", startedDms: ["peerOfA"] }),
    );
    setActivePubkey(A);

    renderProvider();

    expect(screen.getByTestId("theme")).toHaveTextContent("light");
    expect(screen.getByTestId("started")).toHaveTextContent("peerOfA");
  });

  // The leak, stated directly: B must not see A's DM peers.
  it("does not read another account's blob", () => {
    localStorage.setItem(
      accountScopedKey(APP_CONFIG_STORAGE_KEY, A),
      JSON.stringify({ theme: "light", startedDms: ["peerOfA"] }),
    );
    setActivePubkey(B);

    renderProvider();

    expect(screen.getByTestId("started")).toHaveTextContent("");
    expect(screen.getByTestId("theme")).not.toHaveTextContent("light");
  });

  it("hands the pre-scoping blob to the first account only", () => {
    localStorage.setItem(
      APP_CONFIG_STORAGE_KEY,
      JSON.stringify({ theme: "light", startedDms: ["legacyPeer"] }),
    );

    setActivePubkey(A);
    renderProvider().unmount();
    expect(screen.queryByTestId("started")).toBeNull();

    _resetActiveAccountForTests();
    setActivePubkey(B);
    renderProvider();

    expect(screen.getByTestId("started")).toHaveTextContent("");
  });

  it("keeps this tab's synced settings when another tab writes its config", () => {
    const folders = [{ type: "folder", id: "f1", name: "Work", keys: ["c2:a"] }];
    const key = accountScopedKey(APP_CONFIG_STORAGE_KEY, A);
    localStorage.setItem(key, JSON.stringify({ theme: "light", railLayout: folders, channelListWidth: 240 }));
    setActivePubkey(A);
    renderProvider();

    // Another tab, logged in afresh, writes its defaults: a synced slice taken from it
    // would read here as this tab's edit, and be published over the account's copy.
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key,
        newValue: JSON.stringify({ theme: "dark", railLayout: [], channelListWidth: 300 }),
      }));
    });

    expect(screen.getByTestId("rail")).toHaveTextContent(JSON.stringify(folders));
    expect(screen.getByTestId("theme")).toHaveTextContent("light");
    // A per-device setting still follows the other tab.
    expect(screen.getByTestId("width")).toHaveTextContent("300");
  });

  it("adopts the legacy blob for the account that claims it", () => {
    localStorage.setItem(
      APP_CONFIG_STORAGE_KEY,
      JSON.stringify({ theme: "light", startedDms: ["legacyPeer"] }),
    );
    setActivePubkey(A);

    renderProvider();

    expect(screen.getByTestId("started")).toHaveTextContent("legacyPeer");
  });
});
