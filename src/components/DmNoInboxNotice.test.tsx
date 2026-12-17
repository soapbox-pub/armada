import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DmNoInboxNotice } from "@/components/DmNoInboxNotice";

vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ pubkey, name }: { pubkey: string; name?: string }) => <span>{name ?? `name-${pubkey.slice(0, 4)}`}</span>,
}));

const SELF = "5e1f".padEnd(64, "0");
const pk = (prefix: string) => prefix.padEnd(64, "0");

describe("DmNoInboxNotice", () => {
  beforeEach(() => localStorage.clear());

  it("names each member of a group who has no inbox, beside the count", () => {
    render(<DmNoInboxNotice selfPubkey={SELF} peers={[pk("a1ce"), pk("b0b0")]} name="Team" group />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("No messaging inbox found for 2 members, so your messages go to their other relays and yours. They may not see them.");
    expect(status).toHaveTextContent("name-a1ce and name-b0b0");
  });

  it("folds names past five into a count of the others", () => {
    const peers = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"].map(pk);
    render(<DmNoInboxNotice selfPubkey={SELF} peers={peers} name="Team" group />);
    expect(screen.getByRole("status")).toHaveTextContent("name-a100, name-a200, name-a300, name-a400, name-a500, and 2 others");
  });

  it("drops dismissed members from the names", () => {
    const { rerender } = render(<DmNoInboxNotice selfPubkey={SELF} peers={[pk("a1ce")]} name="Team" group />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    rerender(<DmNoInboxNotice selfPubkey={SELF} peers={[pk("a1ce"), pk("b0b0")]} name="Team" group />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("No messaging inbox found for 1 member,");
    expect(status).toHaveTextContent("name-b0b0");
    expect(status).not.toHaveTextContent("name-a1ce");
  });

  it("keeps the one-to-one wording, naming them", () => {
    render(<DmNoInboxNotice selfPubkey={SELF} peers={[pk("a1ce")]} name="Alice" group={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("No messaging inbox found for Alice, so your messages go to their other relays and yours. They may not see them.");
  });
});
