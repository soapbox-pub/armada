/**
 * The relay side of NIP-77, for tests and the release gate's in-page relays. nostr-tools'
 * `Negentropy` is an initiator's engine only: handed an IdList it notes the difference and
 * skips the range, where a relay must answer with its own ids for it (negentropy's reference
 * implementation, non-initiator). This answers as a relay does, on nostr-tools' storage and
 * encodings. Plain TypeScript only: Node loads it as is from `scripts/release-gate.mjs`.
 */
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { nip77 } from "nostr-tools";

const PROTOCOL_VERSION = 0x61;
const SKIP = 0;
const FINGERPRINT = 1;
const ID_LIST = 2;
const FINGERPRINT_SIZE = 16;
const ID_SIZE = 32;

/** A relay's answers to one reconciliation of `items`, each client message in turn. */
export function negentropyRelay(items: Iterable<{ id: string; created_at: number }>): { reconcile(query: string): string } {
  const storage = new nip77.NegentropyStorageVector();
  for (const { id, created_at } of items) storage.insert(created_at, id);
  storage.seal();
  // No frame limit: a test relay answers each message whole.
  const neg = new nip77.Negentropy(storage, Number.MAX_SAFE_INTEGER);
  type Buf = ReturnType<typeof neg.encodeBound>;
  const Buf = neg.encodeBound(neg._bound(0)).constructor as new (bytes?: Uint8Array) => Buf;
  const varint = (n: number): Uint8Array => {
    if (n === 0) return new Uint8Array([0]);
    const out: number[] = [];
    for (let v = n; v !== 0; v = Math.floor(v / 128)) out.push(v % 128);
    out.reverse();
    for (let i = 0; i < out.length - 1; i++) out[i] |= 128;
    return new Uint8Array(out);
  };
  const readVarint = (buf: Buf): number => {
    let n = 0;
    for (;;) {
      if (buf.length === 0) throw new Error("negentropy: message ends early");
      const byte = buf.shift();
      n = n * 128 + (byte & 127);
      if ((byte & 128) === 0) return n;
    }
  };
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

  return {
    reconcile(queryHex: string): string {
      const query = new Buf(hexToBytes(queryHex));
      neg.lastTimestampIn = neg.lastTimestampOut = 0;
      const out = new Buf();
      out.extend(new Uint8Array([PROTOCOL_VERSION]));
      if (query.shift() !== PROTOCOL_VERSION) throw new Error("negentropy: unsupported protocol version");
      const size = storage.size();
      let prevBound = neg._bound(0);
      let prevIndex = 0;
      let skip = false;
      while (query.length !== 0) {
        const o = new Buf();
        const flushSkip = () => {
          if (!skip) return;
          skip = false;
          o.extend(neg.encodeBound(prevBound));
          o.extend(varint(SKIP));
        };
        const currBound = neg.decodeBound(query);
        const mode = readVarint(query);
        const lower = prevIndex;
        const upper = storage.findLowerBound(prevIndex, size, currBound);
        if (mode === SKIP) skip = true;
        else if (mode === FINGERPRINT) {
          const theirs = query.shiftN(FINGERPRINT_SIZE);
          if (same(theirs, storage.fingerprint(lower, upper))) skip = true;
          else {
            flushSkip();
            neg.splitRange(lower, upper, currBound, o);
          }
        } else if (mode === ID_LIST) {
          // Whatever the client holds here, a relay answers with all it holds.
          query.shiftN(ID_SIZE * readVarint(query));
          flushSkip();
          o.extend(neg.encodeBound(currBound));
          o.extend(varint(ID_LIST));
          o.extend(varint(upper - lower));
          storage.iterate(lower, upper, (item) => {
            o.extend(item.id);
            return true;
          });
        } else throw new Error("negentropy: unexpected mode");
        out.extend(o);
        prevIndex = upper;
        prevBound = currBound;
      }
      return bytesToHex(out.unwrap());
    },
  };
}
