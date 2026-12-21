import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ChatHeaderTitle } from "./ChatHeader";

const TOPIC = "First sentence of a long topic. Second sentence.\nA third line that never fits in the bar.";

function renderTitle(form = false) {
  return render(
    <ChatHeaderTitle glyph={() => null} title="general" topic={TOPIC} avatar={null} context="Community" form={form} />,
  );
}

describe("ChatHeaderTitle topic", () => {
  it("opens the whole topic in a dialog from the desktop topic line", () => {
    renderTitle();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: TOPIC }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("general");
    expect(dialog.querySelector("p.whitespace-pre-wrap")?.textContent).toBe(TOPIC);
  });

  it("keeps a form page's subtitle plain text", () => {
    renderTitle(true);
    expect(screen.queryByRole("button", { name: TOPIC })).toBeNull();
  });
});
