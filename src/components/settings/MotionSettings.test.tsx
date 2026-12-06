/**
 * Pausing GIFs and animated emoji is one switch: the media part of Reduce
 * effects, shown below the master whether or not it is on, and usable alone.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MotionSettings } from "@/components/settings/MotionSettings";
import { setReduceEffects, setStillMedia, stillMedia } from "@/lib/reducedMotion";

/** Directly below the master, whatever the master says. */
const mediaSwitch = () => screen.getAllByRole("switch")[1];

describe("MotionSettings", () => {
  afterEach(() => {
    setReduceEffects(false);
    setStillMedia(false);
  });

  it("offers the media switch once, on its own, with the master off", () => {
    render(<MotionSettings />);
    expect(screen.getAllByText("Pause GIFs and animated emoji")).toHaveLength(1);
    expect(screen.getByText(/Just this part of Reduce effects/)).toBeInTheDocument();
    expect(screen.queryByText("Stop animations")).toBeNull();

    fireEvent.click(mediaSwitch());
    expect(stillMedia()).toBe(true);
  });

  it("shows the same single switch among the parts with the master on", () => {
    setReduceEffects(true);
    render(<MotionSettings />);
    expect(screen.getAllByText("Pause GIFs and animated emoji")).toHaveLength(1);
    expect(screen.queryByText(/Just this part/)).toBeNull();
    expect(screen.getByText("Stop animations")).toBeInTheDocument();
    expect(mediaSwitch().getAttribute("aria-checked")).toBe("true");

    fireEvent.click(mediaSwitch());
    expect(stillMedia()).toBe(false);
  });
});
