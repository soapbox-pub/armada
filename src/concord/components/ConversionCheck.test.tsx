/** Manage community's check of a switch to ranked roles (`checkConversion`). */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ConversionCheck } from "@/concord/components/ConversionCheck";

const OWNER = "a".repeat(64);
const h = vi.hoisted(() => ({
  me: "a".repeat(64),
  ranked: true,
  issues: [] as Array<{ channelIdHex: string; name: string; unplaced: boolean; unsealed: boolean; fixable: boolean }>,
  finished: 0,
}));

vi.mock("@/concord/hooks/useRankedRoles", () => ({
  useRankedRoles: () => ({
    folded: { ownerHex: "a".repeat(64), ...(h.ranked ? { rankedRoster: true } : {}), roster: { roles: [], grants: [] } },
    conversionIssues: h.issues,
    activationLeft: 0,
    finishSwitch: async () => void h.finished++,
    isFinishing: false,
    published: 0,
    planned: 0,
  }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: h.me } }) }));

const community = { idHex: "cc".repeat(32) } as never;

describe("ConversionCheck", () => {
  it("shows nothing for a ranked community with nothing left over", () => {
    h.issues = [];
    const { container } = render(<ConversionCheck community={community} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists what the switch left undone and finishes it", async () => {
    h.issues = [
      { channelIdHex: "1".repeat(64), name: "lounge", unplaced: true, unsealed: false, fixable: true },
      { channelIdHex: "2".repeat(64), name: "vault", unplaced: true, unsealed: true, fixable: false },
    ];
    render(<ConversionCheck community={community} />);
    expect(screen.getByText("lounge")).toBeInTheDocument();
    expect(screen.getByText(/Details not sealed to its key · Its key isn't on this device/)).toBeInTheDocument();
    expect(screen.getByText(/1 private channel needs someone who holds its key/)).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Finish now/ })));
    expect(h.finished).toBe(1);
    h.issues = [];
  });

  it("shows nothing before the switch, or to a member who can't manage channels", () => {
    h.ranked = false;
    const { container, rerender } = render(<ConversionCheck community={community} />);
    expect(container).toBeEmptyDOMElement();
    h.ranked = true;
    h.me = "b".repeat(64);
    rerender(<ConversionCheck community={community} />);
    expect(container).toBeEmptyDOMElement();
    h.me = OWNER;
  });
});
