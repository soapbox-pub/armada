import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MemberJoinedNotice } from "@/concord/components/MemberJoinedNotice";

const openProfile = vi.fn();
vi.mock("@/hooks/useOpenProfile", () => ({ useOpenProfile: () => openProfile }));
vi.mock("@/components/DisplayName", () => ({ DisplayName: ({ pubkey }: { pubkey: string }) => <>{pubkey}</> }));

describe("MemberJoinedNotice", () => {
  it("names one member, and opens their profile", () => {
    render(<MemberJoinedNotice members={["ana"]} />);
    expect(screen.getByRole("status").textContent).toBe("ana joined the community");
    fireEvent.click(screen.getByRole("button", { name: "ana" }));
    expect(openProfile).toHaveBeenCalledWith("ana");
  });

  it("names the first three of a run and counts the rest", () => {
    render(<MemberJoinedNotice members={["ana", "ben", "cy", "dee", "eve"]} />);
    expect(screen.getByRole("status").textContent).toBe("ana, ben, cy and 2 others joined the community");
    expect(screen.getAllByRole("button")).toHaveLength(3);
  });
});
