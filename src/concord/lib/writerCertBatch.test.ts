import { schnorr } from "@noble/curves/secp256k1.js";
import { describe, expect, it, vi } from "vitest";

import { bytesToHex, hex32 } from "@/concord/lib/derive";
import { certDigest, signWriterCert, verifyWriterCert, withCertsVerified, type CertCheck } from "@/concord/lib/writers";
import type { VerifyTriple } from "@/lib/verifyCache";

const fill = (n: number) => new Uint8Array(32).fill(n);
const secret = fill(0x21);
const certifier = bytesToHex(schnorr.getPublicKey(secret));
const ec = (t: VerifyTriple) => schnorr.verify(Uint8Array.from(Buffer.from(t.sig, "hex")), hex32(t.id), hex32(t.pubkey));
const batch = () => vi.fn(async (ts: VerifyTriple[]) => ts.map(ec));

/** `n` writers at a digest space of their own (`tag`), the ones in `forged` certified by another key. */
function writers(tag: number, n: number, forged: readonly number[] = []) {
  return Array.from({ length: n }, (_, i) => {
    const digest = certDigest(fill(tag), fill(2), i, fill(3));
    return { i, digest, cert: signWriterCert(forged.includes(i) ? fill(0x22) : secret, digest) };
  });
}

describe("withCertsVerified", () => {
  it("answers from one batch when every certificate holds, and asks for none again", async () => {
    const ws = writers(10, 5);
    const verify = batch();
    const judge = vi.fn((check: CertCheck) => ws.filter((w) => check(certifier, w.digest, w.cert)).map((w) => w.i));
    expect(await withCertsVerified(judge, verify)).toEqual([0, 1, 2, 3, 4]);
    expect(verify.mock.calls.map(([ts]) => ts.length)).toEqual([5]);
    expect(judge).toHaveBeenCalledTimes(1);
    await withCertsVerified(judge, verify);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("never answers on a forged certificate, and leaves the verdict verifyWriterCert gives", async () => {
    const ws = writers(11, 4, [1, 3]);
    const valid = await withCertsVerified((check) => ws.filter((w) => check(certifier, w.digest, w.cert)).map((w) => w.i), batch());
    expect(valid).toEqual([0, 2]);
    expect(ws.filter((w) => verifyWriterCert(certifier, w.digest, w.cert)).map((w) => w.i)).toEqual([0, 2]);
  });

  it("verifies what only a false verdict leads to", async () => {
    const ws = writers(12, 3, [0, 1]);
    const verify = batch();
    const first = await withCertsVerified((check) => ws.find((w) => check(certifier, w.digest, w.cert))?.i, verify);
    expect(first).toBe(2);
    expect(verify.mock.calls.map(([ts]) => ts.length)).toEqual([1, 1, 1]);
  });

  it("refuses a malformed certificate without a verify", async () => {
    const verify = batch();
    expect(await withCertsVerified((check) => check(certifier, fill(1), "zz"), verify)).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });
});
