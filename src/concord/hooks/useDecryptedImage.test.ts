// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let minted = 0;
vi.mock("@/concord/lib/image", () => ({
  decryptImagePointer: vi.fn(async () => `blob:test/${++minted}`),
}));
vi.mock("@/hooks/useBlossomServers", () => ({ useBlossomServers: () => [] }));
vi.mock("@/hooks/useMediaPolicy", () => ({ useMediaPolicy: () => undefined }));

import {
  clearDecryptedImages,
  decryptedImagesHeld,
  resolveDecryptedImage,
  useDecryptedImage,
  useDecryptedImageState,
  useDecryptedImages,
} from "@/concord/hooks/useDecryptedImage";
import { EMOJI_IMAGE_READ } from "@/concord/lib/emojiSet";
import { decryptImagePointer } from "@/concord/lib/image";
import type { ImagePointer } from "@/concord/lib/types";

const pointer = (i: number) => ({ url: `https://blossom.test/${i}`, key: "k", nonce: `n${i}` }) as unknown as ImagePointer;

describe("decrypted image cache", () => {
  let revoked: string[];

  beforeEach(() => {
    revoked = [];
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
  });
  afterEach(() => {
    clearDecryptedImages();
    vi.useRealTimers();
  });

  it("holds a bounded number of images and revokes the ones it drops", async () => {
    vi.useFakeTimers();
    const urls = await Promise.all(Array.from({ length: 200 }, (_, i) => resolveDecryptedImage(pointer(i))));
    expect(decryptedImagesHeld().resolved).toBe(128);
    // Not yet: a caller may still be loading what it was handed.
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(30_000);
    expect(revoked).toEqual(urls.slice(0, 72));
  });

  it("never drops an image a mounted component shows", async () => {
    const { result } = renderHook(() => useDecryptedImage(pointer(1000)));
    await waitFor(() => expect(result.current).not.toBeNull());
    const shown = result.current!;
    await act(async () => {
      await Promise.all(Array.from({ length: 300 }, (_, i) => resolveDecryptedImage(pointer(i))));
    });
    expect(await resolveDecryptedImage(pointer(1000))).toBe(shown);
    expect(revoked).not.toContain(shown);
  });

  it("revokes everything on logout", async () => {
    const url = await resolveDecryptedImage(pointer(1));
    clearDecryptedImages();
    expect(revoked).toContain(url);
    expect(decryptedImagesHeld().resolved).toBe(0);
  });
});

describe("decrypted images for emoji", () => {
  const decrypt = vi.mocked(decryptImagePointer);
  afterEach(() => {
    clearDecryptedImages();
    decrypt.mockReset().mockImplementation(async () => `blob:test/${++minted}`);
    vi.useRealTimers();
  });

  it("tells a read that failed from one still under way", async () => {
    decrypt.mockRejectedValueOnce(new Error("image format not allowed"));
    const { result } = renderHook(() => useDecryptedImageState(pointer(2000), EMOJI_IMAGE_READ));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.src).toBeNull();
    // The emoji's limits reach the read: its cap, no lasting copy, four formats.
    expect(decrypt).toHaveBeenCalledWith(pointer(2000), undefined, [], undefined, EMOJI_IMAGE_READ);
  });

  it("never takes another image's success for a pointer naming another hash", async () => {
    const a = { ...pointer(2100), hash: "a".repeat(64) } as ImagePointer;
    const b = { ...a, hash: "b".repeat(64) } as ImagePointer;
    const first = await resolveDecryptedImage(a);
    decrypt.mockRejectedValueOnce(new Error("image integrity check failed"));
    await expect(resolveDecryptedImage(b)).rejects.toThrow();
    expect(await resolveDecryptedImage(a)).toBe(first);
  });

  it("shows a picker's grid by its deadline with what decrypted, one hung image left out", async () => {
    vi.useFakeTimers();
    decrypt.mockImplementation(async (p) => ((p as ImagePointer).url.endsWith("/2201") ? new Promise<string>(() => {}) : `blob:test/${++minted}`));
    const images = [pointer(2200), pointer(2201)];
    const { result } = renderHook(() => useDecryptedImages(images, EMOJI_IMAGE_READ));
    expect(result.current.settled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(result.current.settled).toBe(true);
    expect([...result.current.srcs.keys()]).toEqual([pointer(2200).url]);
  });

  it("starts a picker's grid from images already decrypted, settled at once", async () => {
    const images = [pointer(2300), pointer(2301)];
    await Promise.all(images.map((p) => resolveDecryptedImage(p)));
    const { result } = renderHook(() => useDecryptedImages(images));
    expect(result.current.settled).toBe(true);
    expect(result.current.srcs.size).toBe(2);
  });
});
