/**
 * A Concord community sized like a real one, its writer rotations delivered three ways:
 *
 *  D1  today (CORD-03 §1): per Channel, a minting delivery on the Channel's access
 *      plane, 48 recipients a part, each part carrying their certificates.
 *  D2  keyring: per member, per rotation, ONE wrap at an inbox address derived from the
 *      root and the member, carrying every rotated Channel's key in one NIP-44 blob.
 *  D3  tagged: per member, per Channel, one wrap on the Channel's access plane with an
 *      opaque root-derived tag a relay can filter by.
 *
 * Everything the reader opens is real (wraps, seals, NIP-44, certificates, locators).
 * Other members' blobs and certificates are random bytes of the exact real length:
 * they are only ever carried, never opened, by the member under test.
 */
import type { NostrEvent } from "@nostrify/nostrify";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { encrypt as nip44Encrypt, getConversationKey } from "nostr-tools/nip44";

import { accessPlane, buildAccessDeliveries } from "@/concord/lib/delivery";
import { bytesToHex, channelWriterGroupKey, hex32, writerScope, type GroupKey } from "@/concord/lib/derive";
import { KIND_REKEY, KIND_SEAL_ENCRYPTED } from "@/concord/lib/kinds";
import { encodeWrappedKey } from "@/concord/lib/rekey";
import { bytesToBase64 } from "@/lib/base64";
import { buildRumor, sealRumor, wrapSeal } from "@/concord/lib/stream";
import type { Community } from "@/concord/lib/types";
import { certDigest, signWriterCert } from "@/concord/lib/writers";

export interface WorldOpts {
  members: number;
  channels: number;
  /** Community-wide writer rotations already on the planes when the member arrives. */
  history: number;
  relays: string[];
  /** Junk wraps on each access plane (any root holder can write one), D1 only. */
  floodPerPlane?: number;
  floodKB?: number;
}

export interface LiveWriter {
  ch: string;
  epoch: number;
  secret: Uint8Array;
  writerPk: string;
  certifierPk: string;
}

export type Mechanism = "D1" | "D2" | "D3";

const rand32 = () => generateSecretKey();
const randHex = (bytes: number) => bytesToHex(crypto.getRandomValues(new Uint8Array(bytes)));
function randB64(len: number): string {
  const raw = crypto.getRandomValues(new Uint8Array(Math.ceil((len * 3) / 4)));
  return Buffer.from(raw).toString("base64").slice(0, len);
}

/** A prototype address keyed by the root: what a relay can be asked for, but only a root holder can name. */
function derivedKey(root: Uint8Array, label: string, member: string): GroupKey {
  const sk = hkdf(sha256, root, undefined, new TextEncoder().encode(`bench/${label}/${member}`), 32);
  const pk = getPublicKey(sk);
  let ck: Uint8Array | undefined;
  return { sk, pk, get convKey() { return (ck ??= getConversationKey(sk, pk)); } } as GroupKey;
}
export const inboxOf = (c: Community, member: string) => derivedKey(c.root, "inbox", member);
export const tagOf = (c: Community, member: string) => bytesToHex(hkdf(sha256, c.root, undefined, new TextEncoder().encode(`bench/tag/${member}`), 16));

export class World {
  readonly community: Community;
  readonly meSk = rand32();
  readonly me = getPublicKey(this.meSk);
  readonly delivererSk = rand32();
  readonly deliverer = getPublicKey(this.delivererSk);
  readonly channels: string[];
  readonly recipients: string[];
  /** Live writer per Channel after each rotation, by rotation number (1-based). */
  readonly rotations: LiveWriter[][] = [];
  private readonly sealer = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, this.delivererSk) };
  private readonly baseSecs = Math.floor(Date.now() / 1000) - 3 * 86_400;
  private blobLen = 0;

  constructor(readonly opts: WorldOpts) {
    const id = rand32();
    this.community = {
      id,
      idHex: bytesToHex(id),
      owner: this.deliverer,
      root: rand32(),
      rootEpoch: 0n,
      heldRoots: [],
      privateChannels: [],
      relays: opts.relays,
      name: "bench",
      ownerSalt: new Uint8Array(32),
    } as unknown as Community;
    this.channels = Array.from({ length: opts.channels }, () => randHex(32));
    const others = Array.from({ length: opts.members - 1 }, () => getPublicKey(rand32()));
    // Mid-roster: a member's blob sits in a middle part of each mint, as most do.
    this.recipients = [...others.slice(0, others.length >> 1), this.me, ...others.slice(others.length >> 1)];
  }

  /** History is dated days back; a rotation past it is dated ahead of any read cursor, as one published later would be. */
  atSecs(rotation: number): number {
    if (rotation > this.opts.history) return Math.floor(Date.now() / 1000) + 6 * 3600 + rotation;
    return this.baseSecs + rotation * 3600;
  }

  /** Mint rotation `n` (community-wide: every Channel's writer moves). */
  rotate(): LiveWriter[] {
    const n = this.rotations.length + 1;
    const live = this.channels.map((ch) => {
      const secret = rand32();
      const certifierSk = rand32();
      const live: LiveWriter & { certifierSk: Uint8Array } = {
        ch,
        epoch: n,
        secret,
        writerPk: channelWriterGroupKey(secret, hex32(ch), n).pk,
        certifierPk: getPublicKey(certifierSk),
        certifierSk,
      };
      return live;
    });
    this.rotations.push(live);
    return live;
  }

  private myCert(l: LiveWriter): string {
    return signWriterCert((l as LiveWriter & { certifierSk: Uint8Array }).certifierSk, certDigest(this.community.id, hex32(l.ch), l.epoch, hex32(this.me)));
  }

  /** NIP-44 to the member for the reader; for anyone else, random text of the length it would have. */
  private encryptFor(plain: string) {
    return async (recipient: string, p: string) => {
      if (recipient === this.me) return nip44Encrypt(p, getConversationKey(this.delivererSk, this.me));
      this.blobLen ||= nip44Encrypt(plain, getConversationKey(this.delivererSk, this.me)).length;
      return randB64(this.blobLen);
    };
  }

  private async wrapOn(rumor: ReturnType<typeof buildRumor>, at: GroupKey, extraTags: string[][] = []): Promise<NostrEvent> {
    const wrap = await wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, at, this.sealer), at, { createdAt: rumor.created_at });
    if (extraTags.length === 0) return wrap;
    // A tag on the outer wrap re-signs it: the wrap is the plane key's own event.
    const { id: _id, sig: _sig, pubkey: _pk, ...template } = wrap;
    return finalizeEvent({ ...template, tags: [...template.tags, ...extraTags] }, at.sk);
  }

  private certsFor(l: LiveWriter, who: readonly string[]): Map<string, string> {
    return new Map(who.map((r) => [r, r === this.me ? this.myCert(l) : randHex(64)]));
  }

  /** D1: rotation `live`'s minting deliveries, every Channel, as published. */
  async d1(live: LiveWriter[]): Promise<NostrEvent[]> {
    const out: NostrEvent[] = [];
    for (const l of live) {
      const plain = bytesToBase64(encodeWrappedKey(writerScope(hex32(l.ch)), BigInt(l.epoch), l.secret));
      const rumors = await buildAccessDeliveries(this.deliverer, this.encryptFor(plain), {
        scopeIdHex: bytesToHex(writerScope(hex32(l.ch))),
        epoch: BigInt(l.epoch),
        key: l.secret,
        recipients: this.recipients,
        atSecs: this.atSecs(l.epoch),
        writer: l.writerPk,
        certs: this.certsFor(l, this.recipients),
        mint: true,
      });
      const plane = accessPlane(this.community, hex32(l.ch));
      for (const r of rumors) out.push(await this.wrapOn(r, plane));
    }
    return out;
  }

  /** D1 junk: wraps on each plane that open to nothing anyone needs. */
  async flood(): Promise<NostrEvent[]> {
    const n = this.opts.floodPerPlane ?? 0;
    if (n === 0) return [];
    const out: NostrEvent[] = [];
    for (const ch of this.channels) {
      const plane = accessPlane(this.community, hex32(ch));
      const rumor = buildRumor({ kind: KIND_REKEY, content: randB64((this.opts.floodKB ?? 20) * 1024), tags: [], pubkey: this.deliverer, createdAtSecs: this.atSecs(0) });
      const one = await this.wrapOn(rumor, plane);
      // Copies with their own ids: a relay serves each; the reader opens each.
      for (let i = 0; i < n; i++) out.push(await this.wrapOn({ ...rumor, created_at: rumor.created_at - i, id: randHex(32) }, plane).catch(() => one));
    }
    return out;
  }

  /** D2: one keyring wrap per member at their inbox. Only the reader's, plus `decoys` others, are built. */
  async d2(live: LiveWriter[], decoys = 8): Promise<{ events: NostrEvent[]; perMemberBytes: number }> {
    const events: NostrEvent[] = [];
    const build = async (member: string) => {
      const keys = live.map((l) => ({ ch: l.ch, epoch: l.epoch, key: bytesToBase64(encodeWrappedKey(writerScope(hex32(l.ch)), BigInt(l.epoch), l.secret)) }));
      const plain = JSON.stringify(keys);
      const wrapped = member === this.me ? nip44Encrypt(plain, getConversationKey(this.delivererSk, this.me)) : randB64(nip44Encrypt(plain, getConversationKey(this.delivererSk, this.me)).length);
      const tags = [["delivery", "keyring"], ...live.map((l) => ["writer", l.ch, String(l.epoch), l.writerPk]), ...live.map((l) => ["cert", l.ch, member === this.me ? this.myCert(l) : randHex(64)])];
      const rumor = buildRumor({ kind: KIND_REKEY, content: wrapped, tags, pubkey: this.deliverer, createdAtSecs: this.atSecs(live[0].epoch) });
      return this.wrapOn(rumor, inboxOf(this.community, member));
    };
    const mine = await build(this.me);
    events.push(mine);
    for (const m of this.recipients.filter((r) => r !== this.me).slice(0, decoys)) events.push(await build(m));
    return { events, perMemberBytes: JSON.stringify(mine).length };
  }

  /** D3: one wrap per member per Channel on the Channel's plane, tagged for its member. */
  async d3(live: LiveWriter[], decoysPerChannel = 4): Promise<{ events: NostrEvent[]; perWrapBytes: number }> {
    const events: NostrEvent[] = [];
    let perWrapBytes = 0;
    const others = this.recipients.filter((r) => r !== this.me).slice(0, decoysPerChannel);
    for (const l of live) {
      const plain = bytesToBase64(encodeWrappedKey(writerScope(hex32(l.ch)), BigInt(l.epoch), l.secret));
      const plane = accessPlane(this.community, hex32(l.ch));
      for (const m of [this.me, ...others]) {
        const [rumor] = await buildAccessDeliveries(this.deliverer, this.encryptFor(plain), {
          scopeIdHex: bytesToHex(writerScope(hex32(l.ch))),
          epoch: BigInt(l.epoch),
          key: l.secret,
          recipients: [m],
          atSecs: this.atSecs(l.epoch),
          writer: l.writerPk,
          certs: this.certsFor(l, [m]),
        });
        const wrap = await this.wrapOn(rumor, plane, [["y", tagOf(this.community, m)]]);
        if (m === this.me) perWrapBytes = JSON.stringify(wrap).length;
        events.push(wrap);
      }
    }
    return { events, perWrapBytes };
  }
}
