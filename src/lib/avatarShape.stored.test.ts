// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ draws: 0 }));
vi.mock("@/lib/canvasProbe", () => ({ canvasReadbackIntact: () => (h.draws++, true) }));

const KEY = "armada:emoji-masks";
const MASK = "data:image/png;base64,c3RvcmVk";

/** A canvas that draws one opaque pixel and encodes to a fixed PNG. */
function stubCanvas() {
  const ctx = {
    font: "", textAlign: "", textBaseline: "",
    measureText: () => ({ width: 100 }),
    fillText: () => {},
    getImageData: (_x: number, _y: number, w: number, hh: number) => {
      const data = new Uint8ClampedArray(w * hh * 4);
      data[(Math.floor(hh / 2) * w + Math.floor(w / 2)) * 4 + 3] = 255;
      return { data, width: w, height: hh };
    },
    drawImage: () => {},
    putImageData: () => {},
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,Y3V0");
}

async function freshModule() {
  vi.resetModules();
  return import("@/lib/avatarShape");
}

/** The signature the module stores masks under, read back off a store it wrote. */
async function storedSig(): Promise<string> {
  const { getEmojiMaskUrl } = await freshModule();
  getEmojiMaskUrl("🦊");
  return (JSON.parse(localStorage.getItem(KEY)!) as { sig: string }).sig;
}

beforeEach(() => {
  localStorage.clear();
  h.draws = 0;
  stubCanvas();
});

describe("stored emoji masks", () => {
  it("stores a settled cut, and serves it to the next launch without drawing", async () => {
    const { getEmojiMaskUrl } = await freshModule();
    expect(getEmojiMaskUrl("🐙")).toBe("data:image/png;base64,Y3V0");
    expect(h.draws).toBe(1);

    const next = await freshModule();
    h.draws = 0;
    expect(next.getEmojiMaskUrl("🐙")).toBe("data:image/png;base64,Y3V0");
    expect(h.draws).toBe(0);
  });

  it("cuts again what another font stack or browser stored", async () => {
    const sig = await storedSig();
    localStorage.setItem(KEY, JSON.stringify({ sig: `${sig} (another)`, masks: { "🐙": MASK } }));
    const { getEmojiMaskUrl } = await freshModule();
    h.draws = 0;
    expect(getEmojiMaskUrl("🐙")).toBe("data:image/png;base64,Y3V0");
    expect(h.draws).toBe(1);
  });

  it("ignores a stored value that isn't a PNG data URL", async () => {
    const sig = await storedSig();
    localStorage.setItem(KEY, JSON.stringify({ sig, masks: { "🐙": "javascript:alert(1)" } }));
    const { getEmojiMaskUrl } = await freshModule();
    h.draws = 0;
    expect(getEmojiMaskUrl("🐙")).toBe("data:image/png;base64,Y3V0");
    expect(h.draws).toBe(1);
  });

  it("writes back no mask from before a logout", async () => {
    const { getEmojiMaskUrl } = await freshModule();
    getEmojiMaskUrl("🐙");
    const { clearBoundedMaps } = await import("@/lib/boundedMap");
    // As the logout purge does: the memory, then the store.
    clearBoundedMaps();
    localStorage.clear();
    getEmojiMaskUrl("🦊");
    const stored = JSON.parse(localStorage.getItem(KEY)!) as { masks: Record<string, string> };
    expect(Object.keys(stored.masks)).toEqual(["🦊"]);
  });
});
