/**
 * The device transfer's cryptography, byte-compatible with Vector's
 * (`vector-core/src/transfer/crypto.rs`): symmetric SPAKE2 over Ed25519 (the `spake2`
 * crate's construction), the joiner's commitment, the transcript every key is bound to,
 * ChaCha20-Poly1305 sealed messages, and the ML-KEM-1024 secret that joins SPAKE2's
 * before the identity is sealed, so a recording stays safe from a quantum computer.
 */

import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { getPublicKey } from "nostr-tools";

const PROTOCOL = utf8ToBytes("vector-transfer-v1");
/** A SPAKE2 message: the symmetric side byte and a compressed Edwards point. */
export const PAKE_MSG_LEN = 33;
const SIDE_SYMMETRIC = 0x53;
/** Digits in the number the user carries from the new device to the old one. */
export const SAS_DIGITS = 6;
export const KEM_PUBLIC_LEN = 1568;
export const KEM_CIPHERTEXT_LEN = 1568;

const Point = ed25519.Point;
const L = Point.Fn.ORDER;
/** The `spake2` crate's symmetric blinding point (python-spake2's ParamsEd25519.S). */
const S = Point.fromHex("6f00dae87c1be1a73b5922ef431cd8f57879569c222d22b1cd71e8546ab8e6f1");

function leToBigInt(bytes: Uint8Array): bigint {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function beToBigInt(bytes: Uint8Array): bigint {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n;
}

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && compare(a, b) === 0;
}

function u16be(n: number): Uint8Array {
  return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
}

/** HKDF-SHA256(salt="", ikm=password, info="SPAKE2 pw", 48 bytes) as a big-endian integer mod ℓ. */
function passwordScalar(password: Uint8Array): bigint {
  return beToBigInt(hkdf(sha256, password, new Uint8Array(0), utf8ToBytes("SPAKE2 pw"), 48)) % L;
}

/** One side's symmetric SPAKE2 run over the canonical code. */
export class Pake {
  readonly msg: Uint8Array;
  private readonly x: bigint;
  private readonly pw: bigint;
  private readonly password: Uint8Array;

  /** `random` is 64 bytes reduced to the secret scalar; injectable for test vectors. */
  constructor(canonicalCode: string, random: Uint8Array = randomBytes(64)) {
    this.password = utf8ToBytes(canonicalCode);
    this.pw = passwordScalar(this.password);
    this.x = leToBigInt(random) % L;
    const m = Point.BASE.multiply(this.x).add(S.multiplyUnsafe(this.pw));
    this.msg = concatBytes(new Uint8Array([SIDE_SYMMETRIC]), m.toBytes());
  }

  /**
   * The shared secret. Refuses our own message reflected back and a point of small
   * order, the two checks the `spake2` crate leaves to its caller.
   */
  finish(peer: Uint8Array): Uint8Array {
    if (peer.length !== PAKE_MSG_LEN) throw new Error("malformed pake message");
    if (equal(peer, this.msg)) throw new Error("reflected pake message");
    let y;
    try {
      // zip215: accept what curve25519-dalek's decompress accepts.
      y = Point.fromBytes(peer.slice(1), true);
    } catch {
      throw new Error("invalid pake point");
    }
    if (y.isSmallOrder()) throw new Error("invalid pake point");
    if (peer[0] !== SIDE_SYMMETRIC) throw new Error("pake failed");
    const k = y.add(S.multiplyUnsafe(this.pw).negate()).multiply(this.x);
    const mine = this.msg.slice(1);
    const theirs = peer.slice(1);
    const [first, second] = compare(mine, theirs) < 0 ? [mine, theirs] : [theirs, mine];
    return sha256(concatBytes(sha256(this.password), sha256(PROTOCOL), first, second, k.toBytes()));
  }
}

/** What the joiner publishes before it sees the shower's message, so it can't choose its own later. */
export function commitment(msg: Uint8Array): Uint8Array {
  return sha256(concatBytes(PROTOCOL, utf8ToBytes("/commit"), msg));
}

/**
 * The meeting room (a pubkey both sides p-tag) for a nameplate. Public by design: a
 * room derived from the words would let anyone watching the relays search the code offline.
 */
export function transferRoom(nameplate: number): string {
  for (let counter = 0; counter < 256; counter++) {
    const digest = sha256(concatBytes(PROTOCOL, utf8ToBytes("/room"), u16be(nameplate), new Uint8Array([counter])));
    if (secp256k1.utils.isValidSecretKey(digest)) return getPublicKey(digest);
  }
  throw new Error("no room key");
}

/** Everything both devices agreed on, in a fixed order with fixed lengths. */
export function transcript(room: string, shower: string, joiner: string, msgShower: Uint8Array, msgJoiner: Uint8Array): Uint8Array {
  return sha256(concatBytes(
    PROTOCOL,
    utf8ToBytes("/transcript"),
    hexToBytes(room),
    hexToBytes(shower),
    hexToBytes(joiner),
    u16be(msgShower.length),
    msgShower,
    u16be(msgJoiner.length),
    msgJoiner,
  ));
}

export type Dir = "showerToJoiner" | "joinerToShower";

/** Sealed message kinds. Each is sent at most once per direction, so the kind is the nonce. */
export const SEALED = { hello: 1, bundle: 2, deny: 3, ack: 4 } as const;
export type SealedKind = (typeof SEALED)[keyof typeof SEALED];

export class SessionKeys {
  private constructor(
    private readonly showerToJoiner: Uint8Array,
    private readonly joinerToShower: Uint8Array,
    private readonly bound: Uint8Array,
    /** The number both screens agree on: shown on the receiver, typed on the sender. */
    readonly sas: string,
    /** What the post-quantum secret is mixed with; never used to encrypt by itself. */
    private readonly chain: Uint8Array,
  ) {}

  static derive(shared: Uint8Array, transcriptHash: Uint8Array): SessionKeys {
    const expand = (label: string, len: number) => hkdf(sha256, shared, transcriptHash, utf8ToBytes(`vector-transfer-v1/${label}`), len);
    const sas = (beToBigInt(expand("sas", 8)) % 10n ** BigInt(SAS_DIGITS)).toString().padStart(SAS_DIGITS, "0");
    return new SessionKeys(expand("shower-to-joiner", 32), expand("joiner-to-shower", 32), transcriptHash, sas, expand("chain", 32));
  }

  /**
   * The keys the identity travels under: SPAKE2's secret and ML-KEM's together, bound
   * to the encapsulation key and ciphertext. Reading the bundle takes breaking both.
   */
  hybrid(kemPublic: Uint8Array, kemCiphertext: Uint8Array, kemShared: Uint8Array): SessionKeys {
    const salt = sha256(concatBytes(
      PROTOCOL,
      utf8ToBytes("/hybrid"),
      this.bound,
      u16be(kemPublic.length),
      kemPublic,
      u16be(kemCiphertext.length),
      kemCiphertext,
    ));
    const ikm = concatBytes(this.chain, kemShared);
    const expand = (label: string) => hkdf(sha256, ikm, salt, utf8ToBytes(`vector-transfer-v1/hybrid/${label}`), 32);
    return new SessionKeys(expand("shower-to-joiner"), expand("joiner-to-shower"), salt, this.sas, new Uint8Array(32));
  }

  /** Whether `typed` is the number, comparing every digit. A keypad's "123-456" reads the same. */
  sasMatches(typed: string): boolean {
    const digits = typed.replace(/[^0-9]/g, "");
    if (digits.length !== SAS_DIGITS) return false;
    let diff = 0;
    for (let i = 0; i < SAS_DIGITS; i++) diff |= digits.charCodeAt(i) ^ this.sas.charCodeAt(i);
    return diff === 0;
  }

  private cipher(dir: Dir, kind: SealedKind) {
    const nonce = new Uint8Array(12);
    nonce[0] = kind;
    const aad = concatBytes(this.bound, new Uint8Array([kind]));
    return chacha20poly1305(dir === "showerToJoiner" ? this.showerToJoiner : this.joinerToShower, nonce, aad);
  }

  seal(dir: Dir, kind: SealedKind, plain: Uint8Array): Uint8Array {
    return this.cipher(dir, kind).encrypt(plain);
  }

  /** The plaintext, or null when it doesn't open under these keys, direction and kind. */
  open(dir: Dir, kind: SealedKind, sealed: Uint8Array): Uint8Array | null {
    if (sealed.length < 16) return null;
    try {
      return this.cipher(dir, kind).decrypt(sealed);
    } catch {
      return null;
    }
  }
}

/** The receiver's ML-KEM-1024 key, held as its 64-byte FIPS 203 seed (d ‖ z). */
export class KemSeed {
  constructor(private readonly seed: Uint8Array = randomBytes(64)) {}

  get publicKey(): Uint8Array {
    return ml_kem1024.keygen(this.seed).publicKey;
  }

  /**
   * The shared secret in `ciphertext`, or null for one of the wrong size. A tampered
   * ciphertext yields an unrelated secret (implicit rejection) the bundle won't open under.
   */
  decapsulate(ciphertext: Uint8Array): Uint8Array | null {
    if (ciphertext.length !== KEM_CIPHERTEXT_LEN) return null;
    const { secretKey } = ml_kem1024.keygen(this.seed);
    try {
      return ml_kem1024.decapsulate(ciphertext, secretKey);
    } finally {
      secretKey.fill(0);
    }
  }
}

/** Encapsulate to the receiver's key, or null if it fails FIPS 203's encapsulation key check. */
export function kemEncapsulate(publicKey: Uint8Array, msg: Uint8Array = randomBytes(32)): { cipherText: Uint8Array; sharedSecret: Uint8Array } | null {
  if (publicKey.length !== KEM_PUBLIC_LEN) return null;
  try {
    return ml_kem1024.encapsulate(publicKey, msg);
  } catch {
    return null;
  }
}

export function kemPublicOk(publicKey: Uint8Array): boolean {
  return kemEncapsulate(publicKey) !== null;
}

export { bytesToHex };
