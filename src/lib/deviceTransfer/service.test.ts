import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startTransfer, type TransferState, TransferStartError } from "./service";

/** An in-memory relay hub: every socket's EVENT reaches every matching REQ, ephemeral, nothing stored. */
class FakeSocket {
  static OPEN = 1;
  static sockets: FakeSocket[] = [];
  static down = new Set<string>();
  readyState = 0;
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  subs = new Map<string, { kinds: number[]; "#p": string[] }>();

  constructor(readonly url: string) {
    FakeSocket.sockets.push(this);
    setTimeout(() => {
      if (FakeSocket.down.has(url)) {
        this.onclose?.();
        return;
      }
      this.readyState = 1;
      this.onopen?.();
    }, 1);
  }

  send(data: string): void {
    const msg = JSON.parse(data);
    if (msg[0] === "REQ") {
      this.subs.set(msg[1], msg[2]);
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(["EOSE", msg[1]]) }), 1);
    } else if (msg[0] === "EVENT") {
      const event = msg[1];
      setTimeout(() => {
        this.onmessage?.({ data: JSON.stringify(["OK", event.id, true, ""]) });
        for (const s of FakeSocket.sockets) {
          if (s.url !== this.url || s.readyState !== 1) continue;
          for (const [id, f] of s.subs) {
            if (f.kinds.includes(event.kind) && event.tags.some((t: string[]) => t[0] === "p" && f["#p"].includes(t[1]))) {
              s.onmessage?.({ data: JSON.stringify(["EVENT", id, event]) });
            }
          }
        }
      }, 1);
    } else if (msg[0] === "CLOSE") {
      this.subs.delete(msg[1]);
    }
  }

  close(): void {
    this.readyState = 3;
    this.subs.clear();
  }
}

function until(states: TransferState[], stage: TransferState["stage"]): Promise<TransferState> {
  return vi.waitFor(() => {
    const s = states.find((x) => x.stage === stage);
    if (!s) throw new Error(`no ${stage} yet: ${JSON.stringify(states.map((x) => x.stage))}`);
    return s;
  }, { timeout: 5000, interval: 5 });
}

describe("device transfer service", () => {
  beforeEach(() => {
    FakeSocket.sockets = [];
    FakeSocket.down.clear();
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("moves an account from a signed-in device to a new one over the relays", async () => {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);
    const relays = ["wss://a.example", "wss://b.example"];
    FakeSocket.down.add("wss://b.example");

    const receiverStates: TransferState[] = [];
    const receiver = await startTransfer({ role: "receiver", relays, onState: (s) => receiverStates.push(s) });
    expect(receiver.code).toMatch(/^\d{1,3}-[a-z]+-[a-z]+-[a-z]+$/);
    expect(receiver.qr).toBe(`Vector transfer code: ${receiver.code}`);

    const senderStates: TransferState[] = [];
    const sender = await startTransfer({ role: "sender", typed: receiver.code!, identity: pubkey, name: "Alice", relays, onState: (s) => senderStates.push(s) });
    expect(sender.code).toBeNull();

    const match = await until(receiverStates, "match");
    await until(senderStates, "approve");
    expect(match).toMatchObject({ sender: nip19.npubEncode(pubkey), name: "Alice" });
    const sas = (match as { sas: string }).sas;

    expect(sender.checkNumber("000000" === sas ? "111111" : "000000")).toMatchObject({ kind: "wrongNumber", triesLeft: 2 });
    expect(sender.checkNumber(sas)).toBeNull();
    expect(sender.approve({ nsec: nip19.nsecEncode(sk) })).toBeNull();

    await until(receiverStates, "received");
    expect(receiver.received()).toEqual({ nsec: nip19.nsecEncode(sk) });
    expect(await until(senderStates, "sent")).toEqual({ stage: "sent", unconfirmed: false });
    receiver.forgetReceived();
    expect(receiver.received()).toBeNull();
    receiver.cancel();
  });

  it("tells the new device when the transfer is declined", async () => {
    const pubkey = getPublicKey(generateSecretKey());
    const relays = ["wss://a.example"];
    const receiverStates: TransferState[] = [];
    const receiver = await startTransfer({ role: "receiver", relays, onState: (s) => receiverStates.push(s) });
    const senderStates: TransferState[] = [];
    const sender = await startTransfer({ role: "sender", typed: receiver.code!, identity: pubkey, relays, onState: (s) => senderStates.push(s) });
    await until(senderStates, "approve");
    sender.deny();
    expect(await until(receiverStates, "error")).toEqual({ stage: "error", error: { kind: "failure", failure: { kind: "denied" } } });
  });

  it("refuses a malformed code, and says so when no relay answers", async () => {
    await expect(startTransfer({ role: "receiver", typed: "7-orbit", relays: ["wss://a.example"], onState: () => {} }))
      .rejects.toMatchObject({ reason: { kind: "malformed" } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      FakeSocket.down.add("wss://a.example");
      const started = startTransfer({ role: "receiver", relays: ["wss://a.example"], onState: () => {} });
      const settled = expect(started).rejects.toBeInstanceOf(TransferStartError);
      await vi.advanceTimersByTimeAsync(9000);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });
});
