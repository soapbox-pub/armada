import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { describe, expect, it } from "vitest";

import { parseCode, type TransferCode } from "./code";
import { type Out, type Presentation, type Role, TransferSession } from "./session";
import { decodeMsg, encodeMsg, type Msg } from "./wire";

const CODE = "7-orbit-lemon-stage";

class Device {
  readonly author = getPublicKey(generateSecretKey());
  readonly session: TransferSession;
  outbox: Msg[] = [];
  events: Out[] = [];

  constructor(role: Role, presentation: Presentation, code: string, identity: string | null = null) {
    this.session = new TransferSession(role, presentation, parseCode(code) as TransferCode, this.author, identity);
    this.absorb(this.session.start());
  }

  absorb(outs: Out[] | unknown): void {
    for (const o of outs as Out[]) {
      if (o.type === "send") this.outbox.push(o.msg);
      else if (o.type === "resend") {
        const last = this.session.lastSent();
        if (last) this.outbox.push(last);
      } else this.events.push(o);
    }
  }

  take(): Msg[] {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  hear(from: string, msgs: Msg[]): void {
    for (const m of msgs) this.absorb(this.session.onMessage(from, decodeMsg(encodeMsg(m))));
  }

  get sas(): string | undefined {
    return this.events.flatMap((e) => (e.type === "matched" ? [e.sas] : []))[0];
  }

  get failure() {
    return this.events.flatMap((e) => (e.type === "failed" ? [e.failure] : []))[0];
  }
}

function pump(a: Device, b: Device): void {
  for (let i = 0; i < 10; i++) {
    const toB = a.take();
    const toA = b.take();
    if (toB.length === 0 && toA.length === 0) return;
    b.hear(a.author, toB);
    a.hear(b.author, toA);
  }
}

function keypair() {
  const sk = generateSecretKey();
  return { nsec: nip19.nsecEncode(sk), pubkey: getPublicKey(sk) };
}

describe("device transfer session", () => {
  for (const senderShows of [true, false]) {
    it(`moves the identity when the ${senderShows ? "sender" : "receiver"} shows the code`, () => {
      const id = keypair();
      const sender = new Device("sender", senderShows ? "shower" : "joiner", CODE, id.pubkey);
      sender.session.setFace("Alice", new Uint8Array([1, 2, 3]));
      const receiver = new Device("receiver", senderShows ? "joiner" : "shower", CODE);
      pump(sender, receiver);
      expect(receiver.sas).toMatch(/^[0-9]{6}$/);
      expect(receiver.events.find((e) => e.type === "matched")).toMatchObject({ sender: id.pubkey });
      expect(receiver.session.senderFace()).toEqual({ name: "Alice", avatar: new Uint8Array([1, 2, 3]) });
      expect(sender.session.isMatched()).toBe(true);

      expect(sender.session.approve({ nsec: id.nsec })).toEqual({ kind: "notReady" });
      expect(sender.session.checkNumber(receiver.sas!)).toBeNull();
      sender.absorb(sender.session.approve({ nsec: id.nsec }));
      pump(sender, receiver);
      expect(receiver.events.find((e) => e.type === "received")).toEqual({ type: "received", bundle: { nsec: id.nsec } });
      expect(sender.events.some((e) => e.type === "acked")).toBe(true);
    });
  }

  it("fails on a different code without moving anything", () => {
    const id = keypair();
    const sender = new Device("sender", "shower", CODE, id.pubkey);
    const receiver = new Device("receiver", "joiner", "7-orbit-lemon-stamp");
    pump(sender, receiver);
    expect(sender.failure).toEqual({ kind: "wrongCode" });
    expect(receiver.failure).toEqual({ kind: "peerAborted", reason: "code" });
  });

  it("ends the session when a third device uses the code", () => {
    const id = keypair();
    const sender = new Device("sender", "shower", CODE, id.pubkey);
    const receiver = new Device("receiver", "joiner", CODE);
    const intruder = new Device("receiver", "joiner", CODE);
    sender.hear(receiver.author, receiver.take());
    sender.hear(intruder.author, intruder.take());
    expect(sender.failure).toEqual({ kind: "contention" });
  });

  it("refuses two signed-in devices and two new ones", () => {
    const id = keypair();
    const a = new Device("sender", "shower", CODE, id.pubkey);
    const b = new Device("sender", "joiner", CODE, id.pubkey);
    pump(a, b);
    expect(a.failure).toEqual({ kind: "roleClash", role: "sender" });
    const c = new Device("receiver", "shower", CODE);
    const d = new Device("receiver", "joiner", CODE);
    pump(c, d);
    expect(c.failure).toEqual({ kind: "roleClash", role: "receiver" });
  });

  it("stops after three wrong numbers, and declining tells the new device", () => {
    const id = keypair();
    const sender = new Device("sender", "joiner", CODE, id.pubkey);
    const receiver = new Device("receiver", "shower", CODE);
    pump(sender, receiver);
    const wrong = receiver.sas!.split("").map((d) => String((Number(d) + 1) % 10)).join("");
    expect(sender.session.checkNumber(wrong)).toEqual({ kind: "wrongNumber", triesLeft: 2 });
    expect(sender.session.checkNumber(wrong)).toEqual({ kind: "wrongNumber", triesLeft: 1 });
    expect(sender.session.checkNumber(wrong)).toEqual({ kind: "wrongNumber", triesLeft: 0 });
    expect(sender.session.isOver()).toBe(true);
    expect(sender.session.checkNumber(receiver.sas!)).toEqual({ kind: "notReady" });

    const sender2 = new Device("sender", "joiner", CODE, id.pubkey);
    const receiver2 = new Device("receiver", "shower", CODE);
    pump(sender2, receiver2);
    sender2.absorb(sender2.session.deny());
    pump(sender2, receiver2);
    expect(receiver2.failure).toEqual({ kind: "denied" });
  });

  it("won't hand over a key other than the one it announced", () => {
    const id = keypair();
    const sender = new Device("sender", "shower", CODE, id.pubkey);
    const receiver = new Device("receiver", "joiner", CODE);
    pump(sender, receiver);
    sender.session.checkNumber(receiver.sas!);
    expect(sender.session.approve({ nsec: keypair().nsec })).toEqual({ kind: "notYours" });
  });

  it("answers a repeat of the message its last one answered, and ignores its own echo", () => {
    const id = keypair();
    const sender = new Device("sender", "shower", CODE, id.pubkey);
    const receiver = new Device("receiver", "joiner", CODE);
    const commit = receiver.take();
    sender.hear(receiver.author, commit);
    const pake = sender.take();
    expect(pake.map((m) => m.t)).toEqual(["pake"]);
    sender.hear(receiver.author, commit);
    expect(sender.take().map((m) => m.t)).toEqual(["pake"]);
    sender.hear(sender.author, pake);
    expect(sender.take()).toEqual([]);
    expect(sender.failure).toBeUndefined();
  });

  it("tells another protocol version apart from a wrong code", () => {
    const receiver = new Device("receiver", "shower", CODE);
    receiver.absorb(receiver.session.onMessage("ab".repeat(32), decodeMsg('{"v":2,"t":"commit","h":"AA=="}')));
    expect(receiver.failure).toEqual({ kind: "version" });
  });
});

describe("transfer code", () => {
  it("reads back however it is typed", async () => {
    const { canonicalCode, codeQr, generateCode } = await import("./code");
    for (let i = 0; i < 200; i++) {
      const code = generateCode();
      const canon = canonicalCode(code);
      expect(parseCode(canon)).toEqual(code);
      expect(parseCode(codeQr(code))).toEqual(code);
      expect(parseCode(canon.replaceAll("-", "–"))).toEqual(code);
      expect(parseCode(`  ${canon.toUpperCase().replaceAll("-", "  ")}  `)).toEqual(code);
      expect(parseCode(canon.split("-").map((p) => p.slice(0, 4)).join("-"))).toEqual(code);
    }
  });

  it("refuses a malformed code and names a misspelt word", () => {
    for (const bad of ["", "7", "7-orbit-lemon", "7-orbit-lemon-stage-vivid", "0-orbit-lemon-stage", "1000-orbit-lemon-stage",
      "x-orbit-lemon-stage", "7-orb-lemon-stage", "vector://transfer#7-orbit-lemon-stage", "７-orbit-lemon-stage"]) {
      expect("kind" in parseCode(bad), bad).toBe(true);
    }
    expect(parseCode("7-orbit-lemon-notaword")).toEqual({ kind: "word", word: "notaword" });
  });

  it("reads a leading zero and a word that prefixes others", async () => {
    const { canonicalCode } = await import("./code");
    expect(canonicalCode(parseCode("007-orbit-lemon-stage") as TransferCode)).toBe("7-orbit-lemon-stage");
    expect(canonicalCode(parseCode("7-act-act-act") as TransferCode)).toBe("7-act-act-act");
    expect(canonicalCode(parseCode("7-acti-lemon-stage") as TransferCode)).toBe("7-action-lemon-stage");
  });
});

describe("transfer wire format", () => {
  it("round-trips every message and tells a version from junk", () => {
    const b = (n: number, len: number) => new Uint8Array(len).fill(n);
    const msgs: Msg[] = [
      { t: "commit", hash: b(7, 32) },
      { t: "pake", pake: b(0x53, 33) },
      { t: "reveal", pake: b(1, 33), hello: b(2, 40) },
      { t: "hello", sealed: b(3, 20) },
      { t: "bundle", kem: b(4, 1568), sealed: b(5, 200) },
      { t: "deny", sealed: b(5, 16) },
      { t: "ack", sealed: b(6, 16) },
      { t: "abort", reason: "mismatch" },
    ];
    for (const m of msgs) expect(decodeMsg(encodeMsg(m))).toEqual({ ok: true, msg: m });
    expect(decodeMsg('{"v":2,"t":"pake","m":"AA=="}')).toEqual({ ok: false, error: "version" });
    for (const junk of ["", "{}", '{"v":1,"t":"pake"}', '{"v":1,"t":"commit","h":"AAAA"}', '{"v":1,"t":"nope"}']) {
      expect(decodeMsg(junk)).toEqual({ ok: false, error: "malformed" });
    }
  });
});
