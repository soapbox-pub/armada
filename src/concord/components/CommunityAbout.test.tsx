import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommunityAbout } from "./CommunityAbout";

afterEach(() => {
  vi.restoreAllMocks();
});

/** jsdom lays nothing out, so fake a clamped paragraph's heights. */
function fakeOverflow(overflowing: boolean) {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(overflowing ? 200 : 40);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
}

describe("CommunityAbout", () => {
  it("renders nothing for an empty or blank description", () => {
    const { container, rerender } = render(<CommunityAbout description={undefined} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<CommunityAbout description={"  \n "} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a short description whole, with no toggle", () => {
    fakeOverflow(false);
    render(<CommunityAbout description="  A place for sailors.  " />);
    expect(screen.getByRole("region", { name: /about this community/i })).toHaveTextContent(/^A place for sailors\.$/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("clamps a long description and expands it on Show more", () => {
    fakeOverflow(true);
    render(<CommunityAbout description={"word ".repeat(500)} />);
    const text = screen.getByText(/word word/);
    expect(text).toHaveClass("line-clamp-3");
    fireEvent.click(screen.getByRole("button", { name: /show more/i }));
    expect(text).not.toHaveClass("line-clamp-3");
    fireEvent.click(screen.getByRole("button", { name: /show less/i }));
    expect(text).toHaveClass("line-clamp-3");
  });
});
