import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SettingsOverlayContext } from "@/lib/settingsOverlay";

import { CommunityListLocked } from "./CommunityListLocked";

const h = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { pubkey: "ab".repeat(32), signer: { nip44: {} } } }),
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({
  useCommunityList: () => ({ data: h.data, isFetching: false, refetch: vi.fn() }),
  openCommunityListFragments: vi.fn(async () => true),
}));

const held = { entries: [], tombstones: [] };

function renderWith(show = vi.fn()) {
  render(
    <SettingsOverlayContext.Provider value={{ open: false, section: "", show, close: vi.fn() }}>
      <CommunityListLocked />
    </SettingsOverlayContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Your communities may be out of date" }));
  return show;
}

describe("CommunityListLocked", () => {
  it("blames the signer and offers Try again when a fragment didn't decrypt", () => {
    h.data = { event: null, list: held, unreadable: true, unopened: [{ id: "1" }] };
    renderWith();
    expect(screen.getByText(/signer couldn't decrypt your community list/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("doesn't blame the signer for a fragment that decrypted but didn't parse, and sends to the replacement", () => {
    h.data = { event: null, list: held, unreadable: true, malformed: true };
    const show = renderWith();
    expect(screen.getByText(/damaged or in a format Armada can't read/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(show).toHaveBeenCalledWith("sync");
  });

  it("asks the signer first when one head didn't decrypt and another didn't parse", () => {
    h.data = { event: null, list: held, unreadable: true, malformed: true, headUnopened: true, unopened: [{ id: "1" }] };
    renderWith();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("still sends a damaged head to the replacement when only an older edition didn't decrypt", () => {
    h.data = { event: null, list: held, unreadable: true, malformed: true, unopened: [{ id: "1" }] };
    renderWith();
    expect(screen.getByText(/damaged or in a format Armada can't read/i)).toBeInTheDocument();
  });
});
