import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReplaceCommunityListRow } from "./ReplaceCommunityListRow";

const h = vi.hoisted(() => ({
  data: undefined as unknown,
  mutateAsync: vi.fn(),
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { pubkey: "ab".repeat(32), signer: { nip44: {} } } }),
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({
  useCommunityList: () => ({ data: h.data }),
  useReplaceUnreadableCommunityList: () => ({ mutateAsync: h.mutateAsync, isPending: false }),
}));

const entry = (byte: string) => ({ community_id: byte.repeat(32), added_at: 1, seed: {}, current: { name: byte } });
const held = { entries: [entry("aa"), entry("bb")], tombstones: [] };

beforeEach(() => {
  h.mutateAsync.mockReset().mockResolvedValue(held);
});

describe("ReplaceCommunityListRow", () => {
  it("is absent while the list decrypts", () => {
    h.data = { event: null, list: held };
    const { container } = render(<ReplaceCommunityListRow />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is absent when the signer only declined", () => {
    h.data = { event: null, list: held, unreadable: true, refused: true };
    const { container } = render(<ReplaceCommunityListRow />);
    expect(container).toBeEmptyDOMElement();
  });

  it("replaces the list only after the confirmation", () => {
    h.data = { event: null, list: held, unreadable: true };
    render(<ReplaceCommunityListRow />);
    expect(screen.getByText(/replace it with the 2 communities this device knows/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Replace community list" }));
    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText(/will drop off your synced list/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Replace list" }));
    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("says the list can't be read, not decrypted, when it decrypted but didn't parse", () => {
    h.data = { event: null, list: held, unreadable: true, malformed: true };
    render(<ReplaceCommunityListRow />);
    expect(screen.getByText("Community list can't be read")).toBeInTheDocument();
    expect(screen.getByText(/damaged or in a format Armada can't read/i)).toBeInTheDocument();
  });

  it("can't be started from a device that holds no communities", () => {
    h.data = { event: null, list: { entries: [], tombstones: [] }, unreadable: true, decryptFailed: true };
    render(<ReplaceCommunityListRow />);
    expect(screen.getByRole("button", { name: "Replace community list" })).toBeDisabled();
  });
});
