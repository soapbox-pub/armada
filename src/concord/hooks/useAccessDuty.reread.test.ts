import { describe, expect, it } from "vitest";

import { rereadDue } from "@/concord/hooks/useAccessDuty";

describe("a holder that can rotate re-reads the Control Plane", () => {
  const now = 1_000_000;

  it("at every tick while a settle is owed or a pass is queued", () => {
    expect(rereadDue(true, now - 1_000, now)).toBe(true);
  });

  it("once a minute otherwise, the backstop for a change its live subscription lost", () => {
    expect(rereadDue(false, now - 30_000, now)).toBe(false);
    expect(rereadDue(false, now - 60_000, now)).toBe(true);
  });

  it("at once with no whole read yet, and again at the next tick after a short one", () => {
    // A short read leaves the last whole read where it was.
    expect(rereadDue(false, 0, now)).toBe(true);
  });
});
