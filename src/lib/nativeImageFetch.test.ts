import { afterEach, describe, expect, it, vi } from "vitest";

const fetchImage = vi.fn();
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android", isPluginAvailable: () => true },
  registerPlugin: () => ({ fetchImage }),
}));

import { fetchNativeImage } from "./nativeImageFetch";

afterEach(() => {
  fetchImage.mockReset();
});

describe("fetchNativeImage", () => {
  it("returns the plugin's bytes as a typed blob", async () => {
    fetchImage.mockResolvedValue({ type: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64") });
    const blob = await fetchNativeImage("https://example.com/a.png");
    expect(blob?.type).toBe("image/png");
    expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("returns null when the plugin refuses", async () => {
    fetchImage.mockResolvedValue({});
    expect(await fetchNativeImage("https://example.com/a.png")).toBeNull();
  });
});
