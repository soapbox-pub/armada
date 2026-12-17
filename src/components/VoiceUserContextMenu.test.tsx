import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PlaybackVolumeValue, VolumeSliderRow } from "@/components/VoiceUserContextMenu";

describe("VolumeSliderRow", () => {
  it("exposes the full 0 to 400 percent user range", () => {
    render(<VolumeSliderRow volume={3.5} apply={vi.fn()} displayName="Alice" />);

    const slider = screen.getByRole("slider", { name: "Volume for Alice" });
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "4");
    expect(slider).toHaveAttribute("aria-valuenow", "3.5");
    expect(slider).toHaveAttribute("aria-valuetext", "350%");
  });

  it("labels screen-share volume and mute separately", () => {
    const apply = vi.fn();
    render(
      <VolumeSliderRow
        volume={1.5}
        apply={apply}
        displayName="Alice"
        target="screenShare"
      />,
    );

    const slider = screen.getByRole("slider", { name: "Screen share volume for Alice" });
    expect(slider).toHaveAttribute("aria-valuemax", "2");
    expect(slider).toHaveAttribute("aria-valuetext", "150%");
    fireEvent.click(screen.getByRole("button", { name: "Mute screen share" }));
    expect(apply).toHaveBeenCalledWith(0);
  });
});

describe("PlaybackVolumeValue", () => {
  it("shows the percentage and marks only a boost past 200 percent", () => {
    const { rerender } = render(<PlaybackVolumeValue volume={2} />);
    expect(screen.getByText("200%")).not.toHaveClass("text-warning");

    rerender(<PlaybackVolumeValue volume={3.5} />);
    expect(screen.getByText("350%")).toHaveClass("text-warning");
  });
});
