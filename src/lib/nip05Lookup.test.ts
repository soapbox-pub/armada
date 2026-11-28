import { describe, expect, it, vi } from "vitest";

import { parseNip05Address } from "./nip05Address";
import { lookupNip05, nip05Pubkey, type Nip05Fetcher } from "./nip05Lookup";

const PK = "d2a09264cf54fc08f89e649e3aa83c025232daa471d63e52c2819719a7b3f5de";

const addr = (s: string) => parseNip05Address(s)!;
const answering = (json: unknown, status = 200): Nip05Fetcher => vi.fn(async () => ({ status, json }));

describe("lookupNip05", () => {
  it("finds the pubkey the domain lists for the name", async () => {
    const fetcher = answering({ names: { aubreykun: PK } });
    expect(await lookupNip05(addr("aubreykun@aubreykun.neocities.org"), fetcher)).toEqual({ status: "found", pubkey: PK });
    expect(fetcher).toHaveBeenCalledWith("https://aubreykun.neocities.org/.well-known/nostr.json?name=aubreykun");
  });

  it("matches the name case-insensitively and asks for it in lowercase", async () => {
    const fetcher = answering({ names: { alice: PK } });
    expect(await lookupNip05(addr("Alice@Example.com"), fetcher)).toEqual({ status: "found", pubkey: PK });
    expect(fetcher).toHaveBeenCalledWith("https://example.com/.well-known/nostr.json?name=alice");
  });

  it("looks up a bare domain as the root name _", async () => {
    const fetcher = answering({ names: { _: PK } });
    expect(await lookupNip05(addr("example.com"), fetcher)).toEqual({ status: "found", pubkey: PK });
    expect(fetcher).toHaveBeenCalledWith("https://example.com/.well-known/nostr.json?name=_");
  });

  it("accepts an uppercase hex pubkey", async () => {
    expect(await lookupNip05(addr("alice@example.com"), answering({ names: { alice: PK.toUpperCase() } })))
      .toEqual({ status: "found", pubkey: PK });
  });

  it("is absent when the name isn't listed, the pubkey is malformed, or the answer isn't a 200", async () => {
    const a = addr("alice@example.com");
    expect(await lookupNip05(a, answering({ names: { bob: PK } }))).toEqual({ status: "absent" });
    expect(await lookupNip05(a, answering({ names: { alice: "npub1xyz" } }))).toEqual({ status: "absent" });
    expect(await lookupNip05(a, answering(undefined))).toEqual({ status: "absent" });
    expect(await lookupNip05(a, answering(undefined, 404))).toEqual({ status: "absent" });
    // A manual redirect surfaces as an opaque status 0.
    expect(await lookupNip05(a, answering(undefined, 0))).toEqual({ status: "absent" });
  });

  it("is unreachable when no answer arrives (offline, or a host without CORS headers)", async () => {
    const fetcher: Nip05Fetcher = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await lookupNip05(addr("alice@example.com"), fetcher)).toEqual({ status: "unreachable" });
  });

  it("never fetches a loopback or private domain", async () => {
    const fetcher = answering({ names: { admin: PK } });
    expect(await lookupNip05(addr("admin@192.168.1.1"), fetcher)).toEqual({ status: "absent" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("nip05Pubkey", () => {
  it("ignores inherited keys", () => {
    expect(nip05Pubkey({ names: {} }, "constructor")).toBeUndefined();
  });
});

describe("lookupNip05 in the desktop app", () => {
  it("asks the shell, which CORS doesn't bind, for a host the page can't read", async () => {
    const fetchNip05 = vi.fn(async () => ({ status: 200, body: JSON.stringify({ names: { aubreykun: PK } }) }));
    vi.stubGlobal("window", { armadaDesktop: { isDesktop: true, fetchNip05 } });
    try {
      expect(await lookupNip05(addr("aubreykun@aubreykun.neocities.org"))).toEqual({ status: "found", pubkey: PK });
      expect(fetchNip05).toHaveBeenCalledWith("https://aubreykun.neocities.org/.well-known/nostr.json?name=aubreykun");
      fetchNip05.mockResolvedValueOnce(null as never);
      expect(await lookupNip05(addr("aubreykun@aubreykun.neocities.org"))).toEqual({ status: "unreachable" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
