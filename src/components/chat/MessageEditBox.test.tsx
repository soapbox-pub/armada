import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [] }) }));
vi.mock("@/hooks/useMentionLabels", () => ({ useMentionLabels: () => () => "@Alice" }));
vi.mock("@/hooks/useMutedPubkeys", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: new Set() }) }));
vi.mock("@/hooks/useSearchProfiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useSearchProfiles")>()),
  useSearchProfiles: () => ({ data: [] }),
}));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name }: { name?: string }) => <span>{name ?? "Alice"}</span>,
}));
vi.mock("@/components/BotPill", () => ({ BotPill: () => null }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }) }));
vi.mock("@/hooks/useUploadFile", () => ({ useUploadFile: () => ({ mutateAsync: vi.fn() }), useUploadPreflight: () => vi.fn() }));
vi.mock("@/components/chat/AttachmentTray", () => ({
  AttachmentPreviewImage: ({ url }: { url: string }) => <img alt="" data-url={url} />,
}));
const uploadAttachment = vi.hoisted(() => vi.fn());
vi.mock("@/lib/attachmentUpload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/attachmentUpload")>()),
  uploadAttachment,
}));

import { MessageEditBox } from "@/components/chat/MessageEditBox";
import { MentionRosterContext } from "@/components/chat/mentionRoster";
import { emojiTags } from "@/concord/lib/emojiSet";
import type { AppScope } from "@/contexts/AppsContext";
import { ChatScopeContext } from "@/contexts/ChatScopeContext";
import { loadEmojiData } from "@/lib/emojiData";

const alice = "a".repeat(64);
const aliceRef = `nostr:${nip19.npubEncode(alice)}`;

function setup(roster: string[] | undefined, opts: { content?: string; tags?: string[][]; scope?: AppScope } = {}) {
  const client = new QueryClient();
  client.setQueryData(["author", alice], { metadata: { name: "Alice" } });
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ChatScopeContext.Provider value={opts.scope}>
        <MentionRosterContext.Provider value={roster}>{children}</MentionRosterContext.Provider>
      </ChatScopeContext.Provider>
    </QueryClientProvider>
  );
  render(<MessageEditBox content={opts.content ?? "hi"} tags={opts.tags ?? []} sendOnEnter onSubmit={onSubmit} onCancel={onCancel} />, { wrapper });
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  const type = (value: string) => act(() => {
    fireEvent.change(field, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
    fireEvent.input(field);
  });
  return { field, type, onSubmit, onCancel };
}

const menu = () => document.querySelector("[data-autocomplete-dropdown]");

afterEach(cleanup);

describe("MessageEditBox mentions", () => {
  it("suggests the room's members and inserts the picked one instead of saving", () => {
    const { field, type, onSubmit } = setup([alice]);
    type("hi @al");
    expect(menu()?.textContent).toContain("Alice");

    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(menu()).toBeNull();

    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(`hi ${aliceRef} `, []);
  });

  it("closes the menu on Escape without cancelling the edit", () => {
    const { field, type, onCancel } = setup([alice]);
    type("hi @al");
    expect(menu()).not.toBeNull();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
  });

  it("opens the menu below a box with no room above it", () => {
    const { field, type } = setup([alice]);
    field.getBoundingClientRect = () => ({ top: 40, bottom: 80, left: 0, right: 300, width: 300, height: 40, x: 0, y: 40, toJSON: () => ({}) });
    type("hi @al");
    const style = (menu() as HTMLElement).style;
    expect(style.top).toBe("86px");
    expect(style.bottom).toBe("");
  });

  it("offers nothing where the room's composer has mentions off", () => {
    const { type } = setup(undefined);
    type("hi @al");
    expect(menu()).toBeNull();
  });
});

describe("MessageEditBox emoji", () => {
  const party = emojiTags({
    shortcode: "party",
    image: { url: `https://blossom.example/${"1".padStart(64, "0")}`, key: "a".repeat(64), nonce: "b".repeat(32), hash: "1".padStart(64, "c") },
    m: "image/png",
  });
  const concord = { kind: "concord", community: {}, channel: {} } as AppScope;

  it("saves the text's emoji with the keys the message carried, inside a Community", () => {
    const { field, onSubmit } = setup(undefined, { content: "hi :party:", tags: party, scope: concord });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("hi :party:", party);
  });

  it("never carries a community emoji's keys anywhere else", () => {
    const { field, onSubmit } = setup(undefined, { content: "hi :party:", tags: party });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("hi :party:", []);
  });
});

describe("MessageEditBox emoji autocomplete", () => {
  beforeAll(async () => {
    await loadEmojiData();
  });

  it("turns a closed :shortcode: into its emoji, as the composer does", () => {
    const { field, type, onSubmit } = setup(undefined);
    type("hi :smile");
    type("hi :smile:");
    expect(field.value).toBe("hi 😄");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("hi 😄", []);
  });

  it("suggests emoji for a :shortcode and inserts the picked one instead of saving", () => {
    const { field, type, onSubmit } = setup(undefined);
    type("hi :smil");
    expect(menu()?.textContent).toContain("😄");
    fireEvent.keyDown(field, { key: "Tab" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(field.value).toMatch(/^hi \p{Extended_Pictographic}/u);
    expect(menu()).toBeNull();
  });

  it("offers an emoticon's emoji, leaving Enter to save the text as typed", () => {
    const { field, type, onSubmit } = setup(undefined);
    type("hi :-)");
    expect(menu()?.textContent).toContain("🙂");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("hi :-)", []);
  });

  it("replaces an emoticon with the emoji arrowed to", () => {
    const { field, type } = setup(undefined);
    type("hi :-)");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("hi 🙂");
  });

  it("opens the menu below a box with no room above it", () => {
    const { field, type } = setup(undefined);
    field.getBoundingClientRect = () => ({ top: 40, bottom: 80, left: 0, right: 300, width: 300, height: 40, x: 0, y: 40, toJSON: () => ({}) });
    type("hi :smil");
    const style = (menu() as HTMLElement).style;
    expect(style.top).toBe("86px");
    expect(style.bottom).toBe("");
  });

  it("closes the menu on Escape without cancelling the edit", () => {
    const { field, type, onCancel } = setup(undefined);
    type("hi :smil");
    expect(menu()).not.toBeNull();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
  });
});

describe("MessageEditBox images", () => {
  const concord = { kind: "concord", community: {}, channel: {} } as AppScope;
  const oldUrl = `https://blossom.example/${"1".padStart(64, "0")}.bin`;
  const newUrl = `https://blossom.example/${"2".padStart(64, "0")}.bin`;
  const enc = ["encryption-algorithm aes-gcm", `decryption-key ${"a".repeat(64)}`, `decryption-nonce ${"b".repeat(32)}`];
  const oldImeta = ["imeta", `url ${oldUrl}`, "m image/png", ...enc];
  const pick = () => {
    fireEvent.click(screen.getByRole("button", { name: "Replace image" }));
    const input = screen.getByTestId("edit-replace-image-input") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["png"], "new.png", { type: "image/png" })] } });
  };

  it("uploads a new image in place of the old, and saves it in the text and the edit's imeta", async () => {
    uploadAttachment.mockResolvedValueOnce({
      url: newUrl,
      tags: [["url", newUrl], ["m", "image/png"], ["x", "f".repeat(64)]],
      encryption: { algorithm: "aes-gcm", key: "c".repeat(64), nonce: "d".repeat(32), ox: "e".repeat(64) },
      isAudio: false,
    });
    const { field, onSubmit } = setup(undefined, { content: `look\n${oldUrl}`, tags: [oldImeta], scope: concord });
    pick();
    expect(uploadAttachment.mock.calls[0][1]).toMatchObject({ encrypt: true });
    await waitFor(() => expect(document.querySelector(`img[data-url="${newUrl}"]`)).not.toBeNull());

    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(`look\n${newUrl}`, [[
      "imeta", `url ${newUrl}`, "m image/png", `x ${"f".repeat(64)}`,
      "encryption-algorithm aes-gcm", `decryption-key ${"c".repeat(64)}`, `decryption-nonce ${"d".repeat(32)}`, `ox ${"e".repeat(64)}`,
    ]]);
  });

  it("holds the save while the new image uploads", async () => {
    let finish: (value: undefined) => void = () => {};
    uploadAttachment.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { field, onSubmit } = setup(undefined, { content: `look\n${oldUrl}`, tags: [oldImeta], scope: concord });
    pick();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeDisabled());
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => finish(undefined));
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(`look\n${oldUrl}`, []);
  });

  it("removes an image from the text and the edit's attachment set", () => {
    const { field, onSubmit } = setup(undefined, { content: `look\n${oldUrl}`, tags: [oldImeta], scope: concord });
    fireEvent.click(screen.getByRole("button", { name: "Remove image" }));
    expect(document.querySelector("img[data-url]")).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("look", [["imeta"]]);
  });

  it("won't save a message whose only image was removed", () => {
    const { field, onSubmit } = setup(undefined, { content: oldUrl, tags: [oldImeta], scope: concord });
    fireEvent.click(screen.getByRole("button", { name: "Remove image" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    ["beside the message's own", `look\n${oldUrl}`, [oldImeta]],
    ["to a message that had none", "look", []],
  ])("adds several images %s", async (_, content, tags) => {
    const urls = ["3", "4"].map((n) => `https://blossom.example/${n.padStart(64, "0")}.bin`);
    for (const url of urls) uploadAttachment.mockResolvedValueOnce({ url, tags: [["url", url], ["m", "image/png"]], isAudio: false });
    const { field, onSubmit } = setup(undefined, { content, tags, scope: concord });
    fireEvent.change(screen.getByTestId("edit-add-image-input"), {
      target: { files: urls.map((_url, i) => new File(["png"], `${i}.png`, { type: "image/png" })) },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith([content, ...urls].join("\n"), [...tags, ...urls.map((url) => ["imeta", `url ${url}`, "m image/png"])]);
  });

  it("offers no image changes where an edit can't carry them", () => {
    setup(undefined, { content: `look\n${oldUrl}`, tags: [oldImeta] });
    expect(screen.queryByRole("button", { name: "Add images" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Replace image" })).toBeNull();
  });
});

describe("MessageEditBox resize", () => {
  // jsdom has no PointerEvent; a MouseEvent carries the button and coordinates.
  globalThis.PointerEvent ??= class extends MouseEvent {} as unknown as typeof PointerEvent;

  it("takes the height its bottom edge is dragged to, past the automatic ceiling, and double-click resets it", () => {
    const { field } = setup(undefined);
    const handle = document.querySelector<HTMLElement>('[data-resize-handle="bottom"]')!;
    handle.setPointerCapture = vi.fn();
    handle.hasPointerCapture = () => true;
    handle.releasePointerCapture = vi.fn();
    expect(field.style.height).toBe("0px");

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 340 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 340 });
    expect(field.style.height).toBe("240px");
    expect(field.style.maxHeight).toBe("none");

    // Moves after the drag ended change nothing.
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 500 });
    expect(field.style.height).toBe("240px");

    fireEvent.doubleClick(handle);
    expect(field.style.height).toBe("0px");
    expect(field.style.maxHeight).toBe("");
  });
});
