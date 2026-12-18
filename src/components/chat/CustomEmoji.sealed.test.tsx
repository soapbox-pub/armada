import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SealedEmoji } from "@/concord/lib/emojiSet";
import type { ImagePointer } from "@/concord/lib/types";

const h = vi.hoisted(() => ({ asked: [] as (ImagePointer | undefined)[] }));
// On screen at once: the decrypt waits for the shared observer.
vi.mock("@/lib/sharedIntersection", () => ({
  observeIntersection: (_el: Element, listener: (e: { isIntersecting: boolean }) => void) => {
    queueMicrotask(() => listener({ isIntersecting: true }));
    return () => {};
  },
}));
vi.mock("@/concord/hooks/useDecryptedImage", () => ({
  useDecryptedImageState: (image: ImagePointer | undefined) => {
    h.asked.push(image);
    if (!image) return { src: null, failed: false };
    return image.key === "bad".padEnd(64, "0") ? { src: null, failed: true } : { src: `blob:${image.key.slice(0, 4)}`, failed: false };
  },
}));

import { CustomEmojiImg } from "@/components/chat/CustomEmoji";
import { rememberSealedEmoji } from "@/concord/lib/sealedEmoji";

const URL_ = "https://blossom.test/lgtm";
const sealedWith = (key: string): SealedEmoji => ({
  shortcode: "lgtm",
  m: "image/png",
  pointer: { url: URL_, key: key.padEnd(64, "0"), nonce: "n".repeat(32), hash: "h".repeat(64) },
});

afterEach(() => {
  h.asked = [];
});

describe("CustomEmojiImg, a community emoji (CORD-04 §11)", () => {
  it("draws with the keys its own message carried, not the ones the Set taught", async () => {
    rememberSealedEmoji([sealedWith("set")]);
    render(<CustomEmojiImg name="lgtm" url={URL_} sealed={sealedWith("mine")} />);
    expect(await screen.findByAltText(":lgtm:")).toHaveAttribute("src", "blob:mine");
    expect(h.asked.filter(Boolean).every((p) => p!.key.startsWith("mine"))).toBe(true);
  });

  it("asks the open Community's Set only when the message carried none", async () => {
    rememberSealedEmoji([sealedWith("set")]);
    render(<CustomEmojiImg name="lgtm" url={URL_} />);
    expect(await screen.findByAltText(":lgtm:")).toHaveAttribute("src", "blob:set0");
  });

  it("is the text it stands for when it won't decrypt", async () => {
    render(<CustomEmojiImg name="lgtm" url={URL_} sealed={sealedWith("bad")} />);
    expect(await screen.findByText(":lgtm:")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
});
