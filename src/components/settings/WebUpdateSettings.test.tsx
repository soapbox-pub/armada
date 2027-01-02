import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WebUpdateSettings } from "./WebUpdateSettings";

import type { DesktopWebUpdateState } from "@/lib/desktop";

function withShell(state: DesktopWebUpdateState) {
  (window as unknown as { armadaDesktop: unknown }).armadaDesktop = { getWebUpdateChannel: async () => state };
}

afterEach(() => {
  delete (window as unknown as { armadaDesktop?: unknown }).armadaDesktop;
});

describe("WebUpdateSettings", () => {
  it("says the app is up to date, with no restart, when nothing is staged", async () => {
    withShell({ channel: "latest", serving: null, pending: false });
    render(<WebUpdateSettings />);
    expect(await screen.findByText("You're on the latest version")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  });

  it("offers the restart once an update is staged", async () => {
    withShell({ channel: "release", serving: null, pending: true });
    render(<WebUpdateSettings />);
    expect(await screen.findByRole("button", { name: "Restart to update" })).toBeInTheDocument();
    expect(screen.queryByText("You're on the latest version")).toBeNull();
  });

  it("claims nothing while updates are off", async () => {
    withShell({ channel: "off", serving: null, pending: false });
    render(<WebUpdateSettings />);
    expect(await screen.findByRole("combobox")).toBeInTheDocument();
    expect(screen.queryByText("You're on the latest version")).toBeNull();
  });
});
