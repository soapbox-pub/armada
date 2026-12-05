import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useVoiceSwitchGuard } from "@/components/VoiceSwitchGuard";
import type { ActiveCall } from "@/contexts/CallContext";
import type { AppConfig } from "@/contexts/AppContext";

const h = vi.hoisted(() => ({
  activeCall: null as ActiveCall | null,
  config: { confirmVoiceSwitch: true } as Partial<AppConfig>,
  updateConfig: vi.fn(),
}));

vi.mock("@/hooks/useCall", () => ({
  useCall: () => ({ activeCall: h.activeCall }),
}));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: h.config, updateConfig: h.updateConfig }),
}));

const inGeneral = {
  relayUrl: "",
  groupId: "room",
  concord: { channel: { name: "general" } },
} as unknown as ActiveCall;

function Harness({ proceed }: { proceed: () => void }) {
  const { guard, dialog } = useVoiceSwitchGuard();
  return (
    <>
      <button onClick={() => guard("lounge", proceed)}>join</button>
      {dialog}
    </>
  );
}

describe("useVoiceSwitchGuard", () => {
  beforeEach(() => {
    h.activeCall = null;
    h.config = { confirmVoiceSwitch: true };
    h.updateConfig.mockReset();
  });

  it("joins straight away when not in a call", () => {
    const proceed = vi.fn();
    render(<Harness proceed={proceed} />);
    fireEvent.click(screen.getByText("join"));
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("joins straight away when the setting is off", () => {
    h.activeCall = inGeneral;
    h.config = { confirmVoiceSwitch: false };
    const proceed = vi.fn();
    render(<Harness proceed={proceed} />);
    fireEvent.click(screen.getByText("join"));
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("asks before leaving the current call, and switches only on confirm", () => {
    h.activeCall = inGeneral;
    const proceed = vi.fn();
    render(<Harness proceed={proceed} />);
    fireEvent.click(screen.getByText("join"));
    expect(proceed).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "You're already in #general. Joining #lounge will leave it.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(h.updateConfig).not.toHaveBeenCalled();
  });

  it("stays in the current call on cancel", () => {
    h.activeCall = inGeneral;
    const proceed = vi.fn();
    render(<Harness proceed={proceed} />);
    fireEvent.click(screen.getByText("join"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(proceed).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("turns the setting off when told not to ask again", () => {
    h.activeCall = inGeneral;
    const proceed = vi.fn();
    render(<Harness proceed={proceed} />);
    fireEvent.click(screen.getByText("join"));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(proceed).toHaveBeenCalledTimes(1);
    const updater = h.updateConfig.mock.calls[0][0] as (c: AppConfig) => AppConfig;
    expect(updater({ confirmVoiceSwitch: true } as AppConfig).confirmVoiceSwitch).toBe(false);
  });
});
