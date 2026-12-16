/**
 * Shared NIP-46 transports are closed by their owner: a closed one stops its
 * sockets, settles its pending publishes, and is never handed out again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NostrEvent } from "@nostrify/nostrify";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  closed = false;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  onerror?: () => void;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.closed) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    });
  }
  send() {}
  close() {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const BUNKER = "b".repeat(64);
const sockets = (match: string) => FakeWebSocket.instances.filter((ws) => ws.url.includes(match));

describe("nip46Transport lifecycle", () => {
  it("closeNip46Transport closes only that transport and forgets it", async () => {
    const { closeNip46Transport, getNip46Transport } = await import("@/lib/nip46Transport");
    const old = getNip46Transport(BUNKER, ["wss://old-a.example", "wss://old-b.example"]);
    const kept = getNip46Transport(BUNKER, ["wss://new.example"]);
    await Promise.resolve();

    closeNip46Transport(BUNKER, ["wss://old-b.example", "wss://old-a.example"]);

    expect(sockets("old-").every((ws) => ws.closed)).toBe(true);
    expect(old.isConnected()).toBe(false);
    expect(sockets("new.").some((ws) => ws.closed)).toBe(false);
    expect(getNip46Transport(BUNKER, ["wss://new.example"])).toBe(kept);
    expect(getNip46Transport(BUNKER, ["wss://old-a.example", "wss://old-b.example"])).not.toBe(old);
  });

  it("closeAllNip46Transports closes every shared transport", async () => {
    const { closeAllNip46Transports, getNip46Transport } = await import("@/lib/nip46Transport");
    const a = getNip46Transport(BUNKER, ["wss://a.example"]);
    getNip46Transport("c".repeat(64), ["wss://c.example"]);
    await Promise.resolve();

    closeAllNip46Transports();

    expect(FakeWebSocket.instances.every((ws) => ws.closed)).toBe(true);
    expect(getNip46Transport(BUNKER, ["wss://a.example"])).not.toBe(a);
  });

  it("remembers a bounded window of response ids for deduping", async () => {
    const { Nip46Transport } = await import("@/lib/nip46Transport");
    const t = new Nip46Transport(["wss://dedupe.example"]);
    await Promise.resolve();
    const ws = sockets("dedupe.")[0];
    const controller = new AbortController();
    const got: string[] = [];
    const iter = t.req([{ kinds: [24133] }], { signal: controller.signal });
    const subId = (t as unknown as { subs: Map<string, unknown> }).subs.keys().next().value as string;
    const pump = (async () => {
      for await (const msg of iter) if (msg[0] === "EVENT") got.push((msg[2] as NostrEvent).id);
    })();
    const send = (id: string) => ws.onmessage?.({ data: JSON.stringify(["EVENT", subId, { id }]) });
    send("first");
    send("first");
    for (let i = 0; i < 1100; i++) send(`id${i}`);
    send("first");
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await pump;
    // A copy within the window is dropped; the oldest id has left it.
    expect(got.filter((id) => id === "first")).toHaveLength(2);
    expect(got).toHaveLength(1102);
    t.close();
  });

  it("close() rejects publishes still waiting on an OK", async () => {
    const { Nip46Transport } = await import("@/lib/nip46Transport");
    const t = new Nip46Transport(["wss://silent.example"]);
    const ev = { id: "x", kind: 24133, pubkey: "", content: "", tags: [], created_at: 0, sig: "" } as NostrEvent;
    const pending = t.event(ev);
    t.close();
    await expect(pending).rejects.toThrow("transport closed");
    expect((t as unknown as { pendingOks: Map<string, unknown> }).pendingOks.size).toBe(0);
  });

  it("a request every relay refused is the relay's answer, not the signer's no", async () => {
    const { Nip46Transport } = await import("@/lib/nip46Transport");
    const { isSignerDecline } = await import("@/lib/signerAnswers");
    const t = new Nip46Transport(["wss://allowlist.example"]);
    await Promise.resolve();
    const ev = { id: "y", kind: 24133, pubkey: "", content: "", tags: [], created_at: 0, sig: "" } as NostrEvent;
    const pending = t.event(ev).then(() => undefined, (err: unknown) => err);
    sockets("allowlist.")[0]!.onmessage?.({ data: JSON.stringify(["OK", "y", false, "blocked: pubkey not on the allowlist"]) });
    const err = await pending;
    expect(err).toMatchObject({ name: "RelayRefusedError", message: "blocked: pubkey not on the allowlist" });
    expect(isSignerDecline(err)).toBe(false);
    t.close();
  });
});
