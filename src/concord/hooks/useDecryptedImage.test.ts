// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let minted = 0;
vi.mock("@/concord/lib/image", () => ({
  decryptImagePointer: vi.fn(async () => `blob:test/${++minted}`),
}));
vi.mock("@/hooks/useBlossomServers", () => ({ useBlossomServers: () => [] }));
vi.mock("@/hooks/useMediaPolicy", () => ({ useMediaPolicy: () => undefined }));

import { clearDecryptedImages, decryptedImagesHeld, resolveDecryptedImage, useDecryptedImage } from "@/concord/hooks/useDecryptedImage";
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
