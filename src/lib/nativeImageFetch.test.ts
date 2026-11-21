import { afterEach, describe, expect, it, vi } from "vitest";

const fetchImage = vi.fn();
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android", isPluginAvailable: () => true },
  registerPlugin: () => ({ fetchImage }),
}));

import { base64ToBytes, fetchNativeImage } from "./nativeImageFetch";

const fromBase64 = (Uint8Array as { fromBase64?: unknown }).fromBase64;

afterEach(() => {
  (Uint8Array as { fromBase64?: unknown }).fromBase64 = fromBase64;
  fetchImage.mockReset();
});

describe("base64ToBytes", () => {
  const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 37) & 255);
  const b64 = Buffer.from(bytes).toString("base64");

  it("decodes every byte value", () => {
    expect([...base64ToBytes(b64)]).toEqual([...bytes]);
  });

  it("decodes the same without the native decoder", () => {
    (Uint8Array as { fromBase64?: unknown }).fromBase64 = undefined;
    expect([...base64ToBytes(b64)]).toEqual([...bytes]);
  });

  it("decodes an empty string", () => {
    expect(base64ToBytes("").length).toBe(0);
  });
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
