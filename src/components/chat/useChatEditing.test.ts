// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ChatMsg } from "@/components/chat/transport";
import { useChatEditing } from "@/components/chat/useChatEditing";

const url = "https://blossom.example/old.png";
const original = { id: "m1", pubkey: "a".repeat(64), kind: 9, content: `look\n${url}`, tags: [["imeta", `url ${url}`, "m image/png"]], created_at: 1 } as ChatMsg;
const replaced = ["imeta", "url https://blossom.example/new.png", "m image/png"];

describe("useChatEditing", () => {
  it.each([true, false])("publishes an edit whose only change is a replaced image (textEffects: %s)", async (textEffects) => {
    const edit = vi.fn();
    const { result } = renderHook(() => useChatEditing({ edit, messages: [original], self: original.pubkey, textEffects }));
    await act(() => result.current.handleEditSubmit(original, original.content, [replaced]));
    expect(edit).toHaveBeenCalledWith(original, original.content, [replaced]);
  });

  it("publishes an edit whose only change is that its images are gone", async () => {
    const edit = vi.fn();
    const { result } = renderHook(() => useChatEditing({ edit, messages: [original], self: original.pubkey, textEffects: true }));
    await act(() => result.current.handleEditSubmit(original, original.content, [["imeta"]]));
    expect(edit).toHaveBeenCalledWith(original, original.content, [["imeta"]]);
  });

  it("still drops an edit that changes nothing", async () => {
    const edit = vi.fn();
    const { result } = renderHook(() => useChatEditing({ edit, messages: [original], self: original.pubkey, textEffects: true }));
    await act(() => result.current.handleEditSubmit(original, original.content, []));
    expect(edit).not.toHaveBeenCalled();
  });
});
