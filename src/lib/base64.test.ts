import { afterEach, describe, expect, it } from "vitest";

import { base64ToBytes, base64urlToBytes, bytesToBase64, bytesToBase64url } from "./base64";

const fromBase64 = (Uint8Array as { fromBase64?: unknown }).fromBase64;

afterEach(() => {
  (Uint8Array as { fromBase64?: unknown }).fromBase64 = fromBase64;
});

const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 37) & 255);
const b64 = Buffer.from(bytes).toString("base64");
const b64url = Buffer.from(bytes).toString("base64url");

describe("base64ToBytes", () => {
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

  it("throws on invalid input", () => {
    expect(() => base64ToBytes("not base64!")).toThrow();
  });
});

describe("base64urlToBytes", () => {
  it("decodes unpadded base64url", () => {
    expect([...base64urlToBytes(b64url)]).toEqual([...bytes]);
  });

  it("decodes padded standard base64 too", () => {
    expect([...base64urlToBytes(b64)]).toEqual([...bytes]);
  });

  it("decodes every remainder length", () => {
    for (let n = 0; n < 6; n++) {
      const slice = bytes.subarray(0, n);
      expect([...base64urlToBytes(Buffer.from(slice).toString("base64url"))]).toEqual([...slice]);
    }
  });
});

describe("bytesToBase64", () => {
  it("encodes padded standard base64", () => {
    expect(bytesToBase64(bytes)).toBe(b64);
  });

  it("encodes past the chunk size", () => {
    const large = Uint8Array.from({ length: 0x8000 * 2 + 5 }, (_, i) => i & 255);
    expect(bytesToBase64(large)).toBe(Buffer.from(large).toString("base64"));
  });

  it("encodes unpadded base64url", () => {
    expect(bytesToBase64url(bytes)).toBe(b64url);
  });
});
