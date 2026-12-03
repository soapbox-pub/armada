import { describe, expect, it } from "vitest";

import { effectivePermissions, roleById, rolesOf, type CommunityRoles, type Role } from "@/concord/lib/roles";

const role = (roleId: string, permissions: bigint, position = 1) => ({ roleId, permissions, position, name: roleId }) as unknown as Role;

describe("a roster's Role index", () => {
  it("answers as a scan does, through every way a fold builds a roster", () => {
    const roster: CommunityRoles = { roles: [role("a", 1n), role("b", 2n)], grants: [{ member: "m1", roleIds: ["b", "a", "gone"] }] };
    // Asked repeatedly, so the index is built.
    for (let i = 0; i < 3; i++) expect(rolesOf(roster, "m1").map((r) => r.roleId)).toEqual(["b", "a"]);
    expect(roleById(roster, "a")?.permissions).toBe(1n);
    expect(rolesOf(roster, "m2")).toEqual([]);

    roster.grants.push({ member: "m2", roleIds: ["a"] });
    expect(rolesOf(roster, "m2").map((r) => r.roleId)).toEqual(["a"]);
    rolesOf(roster, "m2");
    roster.roles.push(role("c", 4n));
    roster.grants.push({ member: "m2", roleIds: ["c"] });
    expect(effectivePermissions(roster, "m2")).toBe(5n);
    effectivePermissions(roster, "m2");
    roster.roles = roster.roles.filter((r) => r.roleId !== "a");
    expect(effectivePermissions(roster, "m2")).toBe(4n);
    expect(roleById(roster, "a")).toBeUndefined();
  });

  it("hands each caller its own array", () => {
    const roster: CommunityRoles = { roles: [role("a", 1n)], grants: [{ member: "m", roleIds: ["a"] }] };
    rolesOf(roster, "m");
    rolesOf(roster, "m").pop();
    expect(rolesOf(roster, "m")).toHaveLength(1);
  });
});
