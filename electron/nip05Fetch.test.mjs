import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { fetchNip05 } = require("./nip05Fetch.js");

const URL_OK = "https://aubreykun.neocities.org/.well-known/nostr.json?name=aubreykun";
const BODY = JSON.stringify({ names: { aubreykun: "d2a09264cf54fc08f89e649e3aa83c025232daa471d63e52c2819719a7b3f5de" } });

describe("fetchNip05", () => {
  it("returns the body of a public host's nostr.json, without cookies or following redirects", async () => {
    const fetchImpl = vi.fn(async () => new Response(BODY, { status: 200 }));
    expect(await fetchNip05(URL_OK, { fetchImpl })).toEqual({ status: 200, body: BODY });
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ credentials: "omit", redirect: "manual" });
  });

  it("reports a non-200 by its status, with no body", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }));
    expect(await fetchNip05(URL_OK, { fetchImpl })).toEqual({ status: 302, body: null });
  });

  it("refuses anything but a public https nostr.json, before asking", async () => {
    const fetchImpl = vi.fn();
    for (const url of [
      "http://example.com/.well-known/nostr.json?name=a",
      "https://localhost/.well-known/nostr.json?name=a",
      "https://192.168.1.4/.well-known/nostr.json?name=a",
      "https://example.com/admin",
      "https://example.com:8443/.well-known/nostr.json?name=a",
      "not a url",
    ]) {
      expect(await fetchNip05(url, { fetchImpl })).toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a public name that resolves to the LAN on a direct connection", async () => {
    const fetchImpl = vi.fn();
    expect(await fetchNip05(URL_OK, { fetchImpl, resolveImpl: async () => ["10.0.0.5"] })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("is null when nothing answers, and past the size cap", async () => {
    expect(await fetchNip05(URL_OK, { fetchImpl: async () => { throw new TypeError("offline"); } })).toBeNull();
    const big = new Uint8Array(1024 * 1024 + 1);
    expect(await fetchNip05(URL_OK, { fetchImpl: async () => new Response(big, { status: 200 }) })).toEqual({ status: 200, body: null });
  });
});
