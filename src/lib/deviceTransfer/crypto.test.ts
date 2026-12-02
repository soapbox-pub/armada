import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";

import { canonicalCode, parseCode, type TransferCode } from "./code";
import {
  commitment,
  KemSeed,
  kemEncapsulate,
  kemPublicOk,
  Pake,
  PAKE_MSG_LEN,
  SEALED,
  SessionKeys,
  transcript,
  transferRoom,
} from "./crypto";
import { VECTOR_TRANSFER_VECTORS as V } from "./vectorVectors";

const code = (s: string) => canonicalCode(parseCode(s) as TransferCode);

describe("device transfer crypto against Vector's", () => {
  it("runs SPAKE2 to the same messages and key", () => {
    const a = new Pake(V.password, hexToBytes(V.randA));
    const b = new Pake(V.password, hexToBytes(V.randB));
    expect(bytesToHex(a.msg)).toBe(V.msgA);
    expect(bytesToHex(b.msg)).toBe(V.msgB);
    expect(bytesToHex(a.finish(b.msg))).toBe(V.key);
    expect(bytesToHex(b.finish(a.msg))).toBe(V.key);
  });

  it("derives the same room, commitment, transcript, number and sealed messages", () => {
    expect(transferRoom(7)).toBe(V.room7);
    expect(transferRoom(999)).toBe(V.room999);
    expect(bytesToHex(commitment(hexToBytes(V.msgA)))).toBe(V.commitA);
    const shower = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const joiner = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
    const t = transcript(V.room7, shower, joiner, hexToBytes(V.msgA), hexToBytes(V.msgB));
    expect(bytesToHex(t)).toBe(V.transcript);
    const keys = SessionKeys.derive(hexToBytes(V.key), t);
    expect(keys.sas).toBe(V.sas);
    expect(bytesToHex(keys.seal("showerToJoiner", SEALED.hello, utf8ToBytes('{"role":"sender"}')))).toBe(V.sealedHello);

    const seed = new KemSeed(hexToBytes(V.kemSeed));
    const pk = seed.publicKey;
    expect(bytesToHex(sha256(pk))).toBe(V.kemPkSha256);
    const enc = kemEncapsulate(pk, hexToBytes(V.kemM))!;
    expect(bytesToHex(sha256(enc.cipherText))).toBe(V.kemCtSha256);
    expect(bytesToHex(enc.sharedSecret)).toBe(V.kemSs);
    expect(bytesToHex(seed.decapsulate(enc.cipherText)!)).toBe(V.kemSs);
    const hybrid = keys.hybrid(pk, enc.cipherText, enc.sharedSecret);
    expect(bytesToHex(hybrid.seal("showerToJoiner", SEALED.bundle, utf8ToBytes('{"nsec":"x"}')))).toBe(V.sealedBundle);
  });
});

describe("device transfer crypto", () => {
  it("agrees on the same code and not on a different one", () => {
    const a = new Pake(code("7-orbit-lemon-stage"));
    const b = new Pake(code("7-orbit-lemon-stage"));
    const c = new Pake(code("7-orbit-lemon-stamp"));
    expect(bytesToHex(a.finish(b.msg))).toBe(bytesToHex(b.finish(a.msg)));
    const d = new Pake(code("7-orbit-lemon-stage"));
    expect(bytesToHex(d.finish(c.msg))).not.toBe(bytesToHex(c.finish(d.msg)));
  });

  it("refuses a reflected or degenerate message", () => {
    const a = new Pake(code("7-orbit-lemon-stage"));
    expect(() => a.finish(a.msg)).toThrow("reflected pake message");
    const identity = new Uint8Array(PAKE_MSG_LEN);
    identity[0] = 0x53;
    identity[1] = 1;
    expect(() => new Pake(code("7-orbit-lemon-stage")).finish(identity)).toThrow("invalid pake point");
    expect(() => new Pake(code("7-orbit-lemon-stage")).finish(new Uint8Array(5).fill(0x53))).toThrow();
  });

  it("binds sealed messages to direction, kind and transcript", () => {
    const keys = SessionKeys.derive(utf8ToBytes("shared"), new Uint8Array(32).fill(1));
    const sealed = keys.seal("joinerToShower", SEALED.hello, utf8ToBytes("hi"));
    expect(keys.open("joinerToShower", SEALED.hello, sealed)).toEqual(utf8ToBytes("hi"));
    expect(keys.open("showerToJoiner", SEALED.hello, sealed)).toBeNull();
    expect(keys.open("joinerToShower", SEALED.bundle, sealed)).toBeNull();
    expect(SessionKeys.derive(utf8ToBytes("shared"), new Uint8Array(32).fill(2)).open("joinerToShower", SEALED.hello, sealed)).toBeNull();
    const flipped = sealed.slice();
    flipped[0] ^= 1;
    expect(keys.open("joinerToShower", SEALED.hello, flipped)).toBeNull();
  });

  it("matches the number however it is typed, and nothing else", () => {
    const keys = SessionKeys.derive(utf8ToBytes("shared"), new Uint8Array(32).fill(3));
    const sas = keys.sas;
    expect(sas).toMatch(/^[0-9]{6}$/);
    for (const sep of ["", " ", "-", ".", "–"]) expect(keys.sasMatches(`${sas.slice(0, 3)}${sep}${sas.slice(3)}`)).toBe(true);
    const wrong = sas.slice(0, 5) + (sas[5] === "9" ? "0" : String(Number(sas[5]) + 1));
    expect(keys.sasMatches(wrong)).toBe(false);
    expect(keys.sasMatches(sas.slice(0, 5))).toBe(false);
  });

  it("round-trips the KEM and checks the encapsulation key", () => {
    const seed = new KemSeed();
    const pk = seed.publicKey;
    const enc = kemEncapsulate(pk)!;
    expect(seed.decapsulate(enc.cipherText)).toEqual(enc.sharedSecret);
    const bent = enc.cipherText.slice();
    bent[0] ^= 1;
    expect(seed.decapsulate(bent)).not.toEqual(enc.sharedSecret);
    expect(seed.decapsulate(enc.cipherText.slice(1))).toBeNull();
    expect(kemPublicOk(pk.slice(1))).toBe(false);
    const outOfRange = pk.slice();
    outOfRange[0] = 0xff;
    outOfRange[1] = 0xff;
    expect(kemPublicOk(outOfRange)).toBe(false);
  });

  it("puts each nameplate in its own room", () => {
    expect(transferRoom(7)).toBe(transferRoom(7));
    expect(transferRoom(7)).not.toBe(transferRoom(8));
  });
});
