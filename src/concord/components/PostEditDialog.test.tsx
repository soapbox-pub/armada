import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PostEditDialog } from "@/concord/components/PostEditDialog";
import { forumSettings } from "@/concord/lib/forumState";

const forum = forumSettings({ name: "f", private: false, forum_tags: [{ id: "0000000a", name: "Red" }, { id: "0000000b", name: "Official", moderated: true }] });
const [RED, OFFICIAL] = forum.tags;

function open(over: Partial<Parameters<typeof PostEditDialog>[0]> = {}) {
  const onSave = vi.fn(async () => undefined);
  const onClose = vi.fn();
  render(<PostEditDialog title="Hi" tags={[OFFICIAL]} poll={false} forum={forum} manages={false} onSave={onSave} onClose={onClose} {...over} />);
  return { onSave, onClose, save: () => fireEvent.click(screen.getByRole("button", { name: "Save" })) };
}

describe("PostEditDialog", () => {
  it("sends only what changed, and leaves a member's moderated tags alone", async () => {
    const { onSave, onClose, save } = open();
    expect(screen.queryByRole("button", { name: "Official" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Red" }));
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith({ tags: [RED.id] });
  });

  it("sends nothing when nothing changed", async () => {
    const { onSave, onClose, save } = open();
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps a poll's title",  () => {
    const poll = open({ poll: true });
    expect(screen.getByLabelText("Post title")).toBeDisabled();
    expect(poll.onSave).not.toHaveBeenCalled();
  });

  it("stays open with the reason when the change fails", async () => {
    const { onClose, save } = open({ manages: true, onSave: async () => { throw new Error("No keys"); } });
    fireEvent.change(screen.getByLabelText("Post title"), { target: { value: "New" } });
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent("No keys");
    expect(onClose).not.toHaveBeenCalled();
  });
});
