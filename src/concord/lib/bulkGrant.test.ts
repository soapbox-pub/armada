import { describe, expect, it } from "vitest";

import { bulkGrantableRoles, MAX_ROLES_PER_MEMBER, Permissions, planBulkGrant, type CommunityRoles, type Role } from "./roles";

const OWNER = "f".repeat(64);
const ADMIN = "a".repeat(64);
const PLAIN = "b".repeat(64);
const OTHER = "c".repeat(64);
const PEER = "d".repeat(64);

const role = (id: string, name: string, position: number, permissions = 0n): Role => ({
  roleId: id.repeat(64),
  name,
  position,
  permissions,
  scope: { kind: "server" },
  color: 0,
});
const stockAdmin = role("1", "Admin", 1, Permissions.MANAGE_ROLES);
const helper = role("2", "Helper", 2, Permissions.MANAGE_ROLES);
const greeter = role("3", "Greeter", 3);
const artist = role("4", "Artist", 4);

const roster: CommunityRoles = {
  roles: [artist, greeter, helper, stockAdmin],
  grants: [
    { member: ADMIN, roleIds: [helper.roleId] },
    { member: PEER, roleIds: [helper.roleId] },
    { member: PLAIN, roleIds: [greeter.roleId] },
  ],
};

describe("bulkGrantableRoles", () => {
  it("lists the Roles beneath the actor in display order, without the stock tiers", () => {
    expect(bulkGrantableRoles(roster, ADMIN, OWNER).map((r) => r.name)).toEqual(["Greeter", "Artist"]);
    expect(bulkGrantableRoles(roster, OWNER, OWNER).map((r) => r.name)).toEqual(["Helper", "Greeter", "Artist"]);
  });

  it("is empty without MANAGE_ROLES", () => {
    expect(bulkGrantableRoles(roster, PLAIN, OWNER)).toEqual([]);
  });
});

describe("planBulkGrant", () => {
  it("grants those missing a Role and leaves those holding every one", () => {
    expect(planBulkGrant(roster, ADMIN, OWNER, [PLAIN, OTHER], [greeter.roleId])).toEqual({
      targets: [OTHER],
      holding: [PLAIN],
      skipped: [],
    });
    expect(planBulkGrant(roster, ADMIN, OWNER, [PLAIN, OTHER], [greeter.roleId, artist.roleId]).targets).toEqual([PLAIN, OTHER]);
  });

  it("skips the owner, the actor and members they don't outrank", () => {
    expect(planBulkGrant(roster, ADMIN, OWNER, [OWNER, ADMIN, PEER, OTHER], [artist.roleId])).toEqual({
      targets: [OTHER],
      holding: [],
      skipped: [OWNER, ADMIN, PEER],
    });
  });

  it("skips a member the new Roles would take past the limit", () => {
    const many = Array.from({ length: MAX_ROLES_PER_MEMBER }, (_, i) => i.toString(16).padStart(64, "0"));
    const full: CommunityRoles = { ...roster, grants: [...roster.grants, { member: OTHER, roleIds: many }] };
    expect(planBulkGrant(full, OWNER, OWNER, [OTHER, PLAIN], [artist.roleId])).toEqual({
      targets: [PLAIN],
      holding: [],
      skipped: [OTHER],
    });
  });
});
