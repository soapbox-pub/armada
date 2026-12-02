/**
 * Thumbnails round a box up to a fixed bucket (so one avatar shown at many
 * sizes shares copies), and anything the browser can't resize — or a host that
 * refuses CORS — falls back to the original rather than to nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ can: false, fetch: vi.fn(async (_url: string): Promise<Blob | null> => null) }));
vi.mock("@/lib/nativeImageFetch", () => ({ canFetchNativeImages: () => native.can, fetchNativeImage: native.fetch }));

import { resetCanvasProbe } from "./canvasProbe";
import { acquireThumb, AnimatedThumb, clearThumbs, posterFrame, releaseThumb, sniffImageType, thumbBucket, thumbsSupported } from "./imageThumb";

describe("imageThumb", () => {
  afterEach(() => {
    clearThumbs();
    vi.unstubAllGlobals();
  });

  it("rounds a box times the pixel ratio up to a bucket, capped at the largest", () => {
    expect(thumbBucket(32, 1)).toBe(64);
    expect(thumbBucket(40, 2)).toBe(128);
    expect(thumbBucket(96, 2)).toBe(256);
    expect(thumbBucket(240, 1.5)).toBe(512);
    expect(thumbBucket(900, 2)).toBe(512);
    // A ratio below 1 never makes a thumbnail smaller than the box.
    expect(thumbBucket(100, 0.5)).toBe(128);
  });

  it("falls back to the original where the browser can't resize", async () => {
    expect(thumbsSupported()).toBe(false);
    const t = acquireThumb("https://x.test/a.jpg", 64, false);
    expect(await t.promise).toBeNull();
    releaseThumb(t.key);
  });

  it("falls back to the original when the host refuses CORS, and asks that host only once", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn());
    vi.stubGlobal("OffscreenCanvas", class {});
    const fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetch);
    expect(await acquireThumb("https://nocors.test/a.jpg", 64, false).promise).toBeNull();
    expect(await acquireThumb("https://nocors.test/b.jpg", 64, false).promise).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("asks again for an image whose download failed, once a while has passed", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn());
    vi.stubGlobal("OffscreenCanvas", class {});
    const fetch = vi.fn(async () => new Response("busy", { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    const first = acquireThumb("https://busy.test/a.jpg", 64, false);
    expect(await first.promise).toBeNull();
    releaseThumb(first.key);
    await Promise.resolve();
    // Within the retry interval the failure stands.
    releaseThumb(acquireThumb("https://busy.test/a.jpg", 64, false).key);
    expect(fetch).toHaveBeenCalledTimes(1);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
    try {
      await acquireThumb("https://busy.test/a.jpg", 64, false).promise;
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("reads a host that refuses CORS through the Android app, where there is one", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn());
    vi.stubGlobal("OffscreenCanvas", class {});
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith("https://nocors.test/")) throw new TypeError("Failed to fetch");
      return new Response(new Blob([new Uint8Array(16)], { type: "image/png" }));
    });
    vi.stubGlobal("fetch", fetch);
    native.can = true;
    native.fetch.mockClear();
    try {
      await acquireThumb("https://nocors.test/a.gif", 64, false).promise;
      await acquireThumb("https://cors.test/b.png", 64, false).promise;
      expect(native.fetch.mock.calls.map(([url]) => url)).toEqual(["https://nocors.test/a.gif"]);
    } finally {
      native.can = false;
    }
  });

  it("leaves an animated image alone unless media is held still", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1000, height: 1000, close() {} })));
    vi.stubGlobal("OffscreenCanvas", class {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Blob([new Uint8Array(16)], { type: "image/gif" }))));
    expect(await acquireThumb("https://x.test/party.gif", 64, false).promise).toBeNull();
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it("tells formats from their bytes when the server mislabels them", () => {
    const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
    expect(sniffImageType(bytes("GIF89a......"), "application/octet-stream")).toBe("image/gif");
    expect(sniffImageType(bytes("RIFF\0\0\0\0WEBPVP8X"), "")).toBe("image/webp");
    expect(sniffImageType(Uint8Array.of(0x89, 0x50, 0x4e, 0x47), "")).toBe("image/png");
    expect(sniffImageType(Uint8Array.of(0xff, 0xd8, 0xff), "x")).toBe("image/jpeg");
    expect(sniffImageType(bytes("<svg"), "image/svg+xml")).toBe("image/svg+xml");
  });

  it("holds the first frame after a subscriber's loops, while another plays on", () => {
    vi.useFakeTimers();
    try {
      const frames = [0, 1, 2].map((n) => ({ n, close() {} }) as unknown as ImageBitmap);
      const anim = new AnimatedThumb(8, 8, frames, [100, 100, 100], Infinity);
      const n = (f: ImageBitmap) => (f as unknown as { n: number }).n;
      const listed: number[] = [];
      const profile: number[] = [];
      anim.subscribe((f) => listed.push(n(f)), 2);
      anim.subscribe((f) => profile.push(n(f)));
      vi.advanceTimersByTime(1000);
      expect(listed).toEqual([0, 1, 2, 0, 1, 2, 0]);
      expect(profile.length).toBeGreaterThan(listed.length);
      // Seen again (back into view): it plays its loops again.
      const again: number[] = [];
      const off = anim.subscribe((f) => again.push(n(f)), 1);
      vi.advanceTimersByTime(1000);
      // A loop's worth of frames from wherever the shared timer is, ending held on the first.
      expect(again.length).toBeGreaterThanOrEqual(3);
      expect(again.length).toBeLessThanOrEqual(4);
      expect(again.at(-1)).toBe(0);
      off();
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the poster frame, not a blank lead frame, after a subscriber's loops", () => {
    vi.useFakeTimers();
    try {
      const frames = [0, 1, 2].map((n) => ({ n, close() {} }) as unknown as ImageBitmap);
      const anim = new AnimatedThumb(8, 8, frames, [100, 100, 100], Infinity, 1);
      const seen: number[] = [];
      anim.subscribe((f) => seen.push((f as unknown as { n: number }).n), 1);
      vi.advanceTimersByTime(1000);
      expect(seen).toEqual([0, 1, 2, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the frame showing the most, the earliest on a tie", () => {
    // A fade-in: black, then brighter, then steady.
    expect(posterFrame([0, 2, 9, 9, 9], (c) => c)).toBe(2);
    // A fade-out keeps its opening.
    expect(posterFrame([9, 5, 0], (c) => c)).toBe(0);
    expect(posterFrame([0, 0], (c) => c)).toBe(0);
    // A long animation is judged on a spread of frames, not just its opening.
    const long = Array.from({ length: 400 }, (_, i) => (i >= 300 ? 10 : 1));
    expect(posterFrame(long, (c) => c)).toBeGreaterThanOrEqual(300);
  });

  it("plays an animation on one timer while watched, and stops after its repetitions", () => {
    vi.useFakeTimers();
    try {
      const frames = [0, 1, 2].map((n) => ({ n, close() {} }) as unknown as ImageBitmap);
      const anim = new AnimatedThumb(8, 8, frames, [100, 100, 100], 1);
      const a: number[] = [];
      const b: number[] = [];
      const offA = anim.subscribe((f) => a.push((f as unknown as { n: number }).n));
      const offB = anim.subscribe((f) => b.push((f as unknown as { n: number }).n));
      vi.advanceTimersByTime(250);
      expect(a).toEqual([0, 1, 2]);
      expect(b).toEqual([0, 1, 2]);
      offA();
      offB();
      vi.advanceTimersByTime(1000);
      expect(a).toEqual([0, 1, 2]);
      // Watched again: plays out its one repetition, then holds.
      const c: number[] = [];
      anim.subscribe((f) => c.push((f as unknown as { n: number }).n));
      vi.advanceTimersByTime(5000);
      expect(c).toEqual([2, 0, 1, 2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a still as a one-frame bitmap where a canvas can't be read back, and never starts a timer for it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const convertToBlob = vi.fn();
    // A fingerprint blocker (Tor Browser): every readback is noise.
    vi.stubGlobal("OffscreenCanvas", class {
      getContext() {
        return { fillStyle: "", fillRect() {}, drawImage() {}, getImageData: () => ({ data: Uint8ClampedArray.from({ length: 16 }, (_, i) => (i * 37) % 251) }) };
      }
      convertToBlob = convertToBlob;
    });
    const made: Array<{ width: number; height: number }> = [];
    vi.stubGlobal("createImageBitmap", vi.fn(async (_src: unknown, opts?: { resizeWidth: number; resizeHeight: number }) => {
      const bitmap = { width: opts?.resizeWidth ?? 2400, height: opts?.resizeHeight ?? 1600, close: vi.fn() };
      made.push(bitmap);
      return bitmap;
    }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Blob([Uint8Array.of(0xff, 0xd8, 0xff)], { type: "image/jpeg" }))));
    resetCanvasProbe();
    try {
      const t = acquireThumb("https://x.test/big.jpg", 64, false);
      const thumb = await t.promise;
      expect(thumb).toBeInstanceOf(AnimatedThumb);
      const anim = thumb as AnimatedThumb;
      expect([anim.width, anim.height]).toEqual([96, 64]);
      expect(anim.bytes).toBe(96 * 64 * 4);
      expect(convertToBlob).not.toHaveBeenCalled();
      // Only the full-size decode is closed; the small copy is what is held.
      expect(made[0]).toMatchObject({ width: 2400 });
      expect((made[0] as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalled();
      const drawn: unknown[] = [];
      const off = anim.subscribe((f) => drawn.push(f));
      expect(drawn).toEqual([made[1]]);
      expect(vi.getTimerCount()).toBe(0);
      off();
      releaseThumb(t.key);
    } finally {
      resetCanvasProbe();
      vi.useRealTimers();
    }
  });
});
