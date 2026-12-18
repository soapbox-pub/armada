import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GrantRolesDialog } from "@/concord/components/GrantRolesDialog";
import type { CommunityRoles, Role } from "@/concord/lib/roles";

const OWNER = "f".repeat(64);
const A = "a".repeat(64);
const B = "b".repeat(64);
const role = (id: string, name: string, position: number): Role => ({
  roleId: id.repeat(64),
  name,
  position,
  permissions: 0n,
  scope: { kind: "server" },
  color: 0,
});
const greeter = role("1", "Greeter", 1);
const artist = role("2", "Artist", 2);
const roster: CommunityRoles = { roles: [greeter, artist], grants: [{ member: A, roleIds: [greeter.roleId] }] };

type Confirm = (members: string[], roleIds: string[]) => Promise<{ member: string; message: string }[]>;

function open(onConfirm = vi.fn<Confirm>(async () => []), onClose = vi.fn()) {
  render(
    <GrantRolesDialog
      members={[A, B]}
      roles={[greeter, artist]}
      roster={roster}
      me={OWNER}
      ownerHex={OWNER}
      channelName={() => undefined}
      onClose={onClose}
      onConfirm={onConfirm}
    />,
  );
  return { onConfirm, onClose };
}

describe("GrantRolesDialog", () => {
  it("gives the picked roles to the members missing one of them", async () => {
    const { onConfirm, onClose } = open();
    expect(screen.getByRole("button", { name: /give roles/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /greeter/i }));
    expect(screen.getByText("1 selected member already has them.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /artist/i }));
    fireEvent.click(screen.getByRole("button", { name: "Give to 2 members" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onConfirm).toHaveBeenCalledWith([A, B], [greeter.roleId, artist.roleId], expect.any(Function));
  });

  it("retries only the members whose grant didn't land", async () => {
    const onConfirm = vi.fn<Confirm>(async (members) => (members.length > 1 ? [{ member: B, message: "relay said no" }] : []));
    const { onClose } = open(onConfirm);
    fireEvent.click(screen.getByRole("checkbox", { name: /artist/i }));
    fireEvent.click(screen.getByRole("button", { name: "Give to 2 members" }));
    expect(await screen.findByText("relay said no")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /retry failed/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onConfirm).toHaveBeenLastCalledWith([B], [artist.roleId], expect.any(Function));
  });
});
