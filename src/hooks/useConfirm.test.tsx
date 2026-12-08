import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useConfirm } from "./useConfirm";

function Harness({ onAnswer }: { onAnswer: (ok: boolean) => void }) {
  const { confirm, dialog } = useConfirm();
  return (
    <>
      <button type="button" onClick={() => void confirm("Really do it?").then(onAnswer)}>
        Ask
      </button>
      {dialog}
    </>
  );
}

describe("useConfirm", () => {
  it("asks in the app, never through window.confirm", async () => {
    const suppressed = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onAnswer = vi.fn();
    render(<Harness onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText("Really do it?")).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(onAnswer).toHaveBeenCalledWith(true);
    expect(suppressed).not.toHaveBeenCalled();
    suppressed.mockRestore();
  });

  it("answers no on cancel", async () => {
    const onAnswer = vi.fn();
    render(<Harness onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await screen.findByText("Really do it?");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    expect(onAnswer).toHaveBeenCalledWith(false);
    expect(onAnswer).toHaveBeenCalledOnce();
  });
});
