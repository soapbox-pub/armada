/**
 * Posting in a restricted Channel as one of its writers (CORD-03 §1): the live
 * writer epoch's secret and this member's certificate, delivered on the Channel's
 * access plane at its writer scope, and the address and tags a post sends with.
 * Ported from Vector's `service/writing.rs` (`collect_writers`, `usable_writer`,
 * `send_group`, `as_writer`).
 */

import { forgetRefused, noteRefused, refusedBefore } from "@/concord/lib/blobOnce";
import type { FoldedControl } from "@/concord/lib/control";
import { bytesToHex, certifierScope, channelWriterGroupKey, hex32, writerScope, type GroupKey } from "@/concord/lib/derive";
import type { ParsedDelivery } from "@/concord/lib/delivery";
import { kickedInto, type GuestbookHistory } from "@/concord/lib/guestbook";
import { mayCommentIn } from "@/concord/lib/forumState";
import { decodeWrappedKey, myLocator } from "@/concord/lib/rekey";
import { base64ToBytes } from "@/lib/base64";
import { channelPermissions, hasPermission, Permissions } from "@/concord/lib/roles";
import { KIND_COMMENT, KIND_MESSAGE, KIND_REACTION } from "@/concord/lib/kinds";
import { maySendKind, rightsCover, rightsOf } from "@/concord/lib/writerRights";
import { certDigest, certifierOf, ledgerLocked, ledgerRestricted, ridesWriterAddress, scopeCovers, scopedCertDigest, stopped, verifyWriterCert, writerWindows, type Ledger } from "@/concord/lib/writers";
import { schnorr } from "@noble/curves/secp256k1.js";

import { BoundedMap } from "@/lib/boundedMap";
import { KvPrefixCache } from "@/lib/db/kvCache";
import { isSignerDecline } from "@/lib/signerAnswers";

/**
 * What this device holds for one writer epoch, all hex: its secret and this member's
 * certificate; as a minter the secret and certifier it minted, reused on a retry; as a
 * manager the certifier handed to it.
 */
interface HeldWriter {
  secret?: string;
  cert?: string;
  /** A Locked Channel's scoped certificate, and the CORD-04 bits it covers in decimal. */
  rcert?: string;
  rights?: string;
  minted?: string;
  mintedCertifier?: string;
  certifier?: string;
}

const held = new KvPrefixCache<HeldWriter>({ prefix: "c2writer:" });

const heldId = (communityIdHex: string, channelIdHex: string, epoch: number) => `${communityIdHex}:${channelIdHex}:${epoch}`;

/** Since when this device could post in a Channel without its key, kept across restarts (Vector `postable_since`). */
const postable = new KvPrefixCache<number>({ prefix: "c2wpost:" });

/**
 * Warm the store; reads before it lands miss. True once it holds what was stored: a
 * write before that would replace a stored record with what a cold read saw.
 */
export async function writerKeysReady(): Promise<boolean> {
  await Promise.all([held.ready(), postable.ready()]);
  return held.warmed && postable.warmed;
}

/** Wait until KV holds this device's record for writer `epoch`: before a ledger edition names a secret only it holds. */
export async function persistWriterKeys(communityIdHex: string, channelIdHex: string, epoch: number): Promise<void> {
  const id = heldId(communityIdHex, channelIdHex, epoch);
  const h = held.get(id);
  if (h) await held.setDurable(id, h);
}

/** Drop every writer and certifier secret this device holds in a Community, once it leaves it (CORD-03 §1). */
export async function forgetWriterKeys(communityIdHex: string): Promise<void> {
  await Promise.all([held.ready(), postable.ready()]);
  for (const cache of [held, postable] as KvPrefixCache<unknown>[]) {
    for (const id of cache.ids()) if (id.startsWith(`${communityIdHex}:`)) cache.delete(id);
  }
}

/** Since when this device could post in a Channel without holding its live key; cleared once it holds one. */
export function postableSince(communityIdHex: string, channelIdHex: string, keyless: boolean, nowMs: number): number {
  const id = `${communityIdHex}:${channelIdHex}`;
  if (!keyless) {
    if (postable.get(id) !== undefined) postable.delete(id);
    return Number.MAX_SAFE_INTEGER;
  }
  const at = postable.get(id);
  if (at !== undefined) return at;
  postable.set(id, nowMs);
  return nowMs;
}

export function subscribeWriterKeys(listener: () => void): () => void {
  return held.subscribe(listener);
}

/** The writer epoch taking posts now and its address, when the ledger restricts the Channel. */
export function currentWriter(l: Ledger | undefined): { epoch: number; pk: string; from: number } | undefined {
  if (!l || !ledgerRestricted(l)) return undefined;
  const live = writerWindows(l).find((w) => w.to === undefined);
  return live ? { epoch: live.epoch, pk: live.pk, from: live.from } : undefined;
}

/** The secret this device holds for writer `epoch`, when it derives to `pk`. */
function heldSecret(communityIdHex: string, channelIdHex: string, epoch: number, pk: string): Uint8Array | undefined {
  const h = held.get(heldId(communityIdHex, channelIdHex, epoch));
  for (const hex of [h?.secret, h?.minted]) {
    if (!hex || !/^[0-9a-f]{64}$/.test(hex)) continue;
    const secret = hex32(hex);
    if (channelWriterGroupKey(secret, hex32(channelIdHex), epoch).pk === pk) return secret;
  }
  return undefined;
}

/** The secret this device minted for writer `epoch`, minted now if it holds none (Vector `minted_scope`). */
export function mintedSecrets(communityIdHex: string, channelIdHex: string, epoch: number): { secret: Uint8Array; certifier: Uint8Array } {
  const id = heldId(communityIdHex, channelIdHex, epoch);
  const prior = held.get(id) ?? {};
  const secret = prior.minted ?? bytesToHex(randomSecret());
  const certifier = prior.mintedCertifier ?? bytesToHex(randomSecret());
  if (prior.minted !== secret || prior.mintedCertifier !== certifier) held.set(id, { ...prior, minted: secret, mintedCertifier: certifier });
  return { secret: hex32(secret), certifier: hex32(certifier) };
}

/** Record this device's own writer secret and certificate for `epoch`, as a minter that is among its writers. */
export function storeOwnWriter(communityIdHex: string, channelIdHex: string, epoch: number, secret: Uint8Array, cert?: string, scoped?: ScopedCert): void {
  const id = heldId(communityIdHex, channelIdHex, epoch);
  held.set(id, {
    ...(held.get(id) ?? {}),
    secret: bytesToHex(secret),
    ...(cert ? { cert } : {}),
    ...(scoped ? { rcert: scoped.cert, rights: scoped.rights.toString() } : {}),
  });
}

/** A scoped writer certificate and the CORD-04 bits it covers (CORD-03 §1). */
export interface ScopedCert {
  cert: string;
  rights: bigint;
}

/** The certifier secret held for writer `epoch`, minted or handed over, when it is the one the ledger names (Vector `certifier_held`). */
export function heldCertifier(communityIdHex: string, ledger: Ledger, epoch: number): Uint8Array | undefined {
  const named = certifierOf(ledger, epoch);
  const h = held.get(heldId(communityIdHex, ledger.channel, epoch));
  for (const hex of [h?.certifier, h?.mintedCertifier]) {
    if (!hex || !named) continue;
    if (bytesToHex(schnorr.getPublicKey(hex32(hex))) === named) return hex32(hex);
  }
  return undefined;
}

/** The live writer secret this device holds, given or minted, when it derives to the ledger's address (Vector `live_writer`). */
export function heldLiveSecret(communityIdHex: string, ledger: Ledger | undefined): { epoch: number; secret: Uint8Array; pk: string } | undefined {
  const live = currentWriter(ledger);
  if (!ledger || !live) return undefined;
  const h = held.get(heldId(communityIdHex, ledger.channel, live.epoch));
  for (const hex of [h?.secret, h?.minted]) {
    if (!hex) continue;
    if (channelWriterGroupKey(hex32(hex), hex32(ledger.channel), live.epoch).pk === live.pk) return { epoch: live.epoch, secret: hex32(hex), pk: live.pk };
  }
  return undefined;
}

function popcount(n: bigint): number {
  let c = 0;
  for (let x = n; x > 0n; x >>= 1n) c += Number(x & 1n);
  return c;
}

function randomSecret(): Uint8Array {
  return schnorr.utils.randomSecretKey();
}

/** This member's certificate for writer `epoch`, when the ledger's certifier signed it. */
function heldCert(communityId: Uint8Array, ledger: Ledger, epoch: number, me: string): string | undefined {
  const certifier = certifierOf(ledger, epoch);
  const cert = held.get(heldId(bytesToHex(communityId), ledger.channel, epoch))?.cert;
  if (!certifier || !cert) return undefined;
  return verifyCert(communityId, ledger, epoch, me, cert) ? cert : undefined;
}

function verifyCert(communityId: Uint8Array, ledger: Ledger, epoch: number, writer: string, cert: string): boolean {
  const certifier = certifierOf(ledger, epoch);
  return certifier !== undefined && verifyWriterCert(certifier, certDigest(communityId, hex32(ledger.channel), epoch, hex32(writer)), cert);
}

function verifyScopedCert(communityId: Uint8Array, ledger: Ledger, epoch: number, writer: string, scoped: ScopedCert): boolean {
  const certifier = certifierOf(ledger, epoch);
  return certifier !== undefined && verifyWriterCert(certifier, scopedCertDigest(communityId, hex32(ledger.channel), epoch, hex32(writer), scoped.rights), scoped.cert);
}

/** This member's scoped certificate for writer `epoch`, when the ledger's certifier signed it (Vector `my_scoped_cert`). */
function heldScopedCert(communityId: Uint8Array, ledger: Ledger, epoch: number, me: string): ScopedCert | undefined {
  const h = held.get(heldId(bytesToHex(communityId), ledger.channel, epoch));
  if (!h?.rcert || !h.rights || !/^(0|[1-9][0-9]*)$/.test(h.rights)) return undefined;
  const scoped = { cert: h.rcert, rights: BigInt(h.rights) };
  return verifyScopedCert(communityId, ledger, epoch, me, scoped) ? scoped : undefined;
}

function manages(control: FoldedControl, me: string): boolean {
  return me === control.ownerHex || (!control.banned.has(me) && hasPermission(control.roster, me, Permissions.MANAGE_CHANNELS));
}

/** What a writer posts with: the epoch it commits, its certificate, and the key signing its wraps. */
export interface UsableWriter {
  epoch: number;
  cert?: string;
  /** A scoped certificate covering the write, where no whole one is held. */
  scoped?: ScopedCert;
  /** The epoch's writer secret; `sk` and `pk` are the address it derives. */
  secret: Uint8Array;
  sk: Uint8Array;
  pk: string;
}

/**
 * The live writer key this member may make a write of `kind` with (Vector `usable_writer`):
 * the Roster lets them make it, the secret is held, a certificate covering it too where the
 * epoch names a certifier, they weren't stopped, and, unless they manage, weren't kicked
 * while it held.
 */
export function usableWriter(
  control: FoldedControl | undefined,
  communityId: Uint8Array,
  channelIdHex: string,
  me: string,
  history?: GuestbookHistory,
  kind: number = KIND_MESSAGE,
): UsableWriter | undefined {
  const ledger = control?.writers?.get(channelIdHex);
  const live = currentWriter(ledger);
  if (!control || !ledger || !live || !maySendKind(control, me, channelIdHex, kind)) return undefined;
  const secret = heldSecret(bytesToHex(communityId), channelIdHex, live.epoch, live.pk);
  if (!secret) return undefined;
  const cert = heldCert(communityId, ledger, live.epoch, me);
  const scoped = cert ? undefined : heldScopedCert(communityId, ledger, live.epoch, me);
  const covering = scoped && scopeCovers(scoped.rights, kind) ? scoped : undefined;
  if (certifierOf(ledger, live.epoch) && !cert && !covering) return undefined;
  if (stopped(ledger, live.epoch, me, Number.MAX_SAFE_INTEGER)) return undefined;
  if (!manages(control, me) && history !== undefined && kickedInto(history, me, live.from)) return undefined;
  const address = channelWriterGroupKey(secret, hex32(channelIdHex), live.epoch);
  return { epoch: live.epoch, ...(cert ? { cert } : {}), ...(covering ? { scoped: covering } : {}), secret, sk: address.sk, pk: address.pk };
}

/** Whether the Channel resolves Send Messages for this member; a legacy Roster holds no such bit (Vector `send_chat_message_at`). */
export function sendsIn(control: FoldedControl | undefined, channelIdHex: string, me: string): boolean {
  if (!control || control.roster.everyone === undefined) return true;
  const isPrivate = control.channels.get(channelIdHex)?.isPrivate ?? false;
  return (channelPermissions(control.roster, control.ownerHex, me, channelIdHex, isPrivate) & Permissions.SEND_MESSAGES) !== 0n;
}

/** Whether this member may post in the Channel now: Send Messages, and a restricted one takes only its writers (Vector `can_post`). */
export function canPostIn(control: FoldedControl | undefined, communityId: Uint8Array | undefined, channelIdHex: string | undefined, me: string | undefined, history?: GuestbookHistory): boolean {
  if (!control || !communityId || !channelIdHex || !me) return true;
  if (!sendsIn(control, channelIdHex, me)) return false;
  if (!ledgerRestricted(control.writers?.get(channelIdHex))) return true;
  return usableWriter(control, communityId, channelIdHex, me, history) !== undefined;
}

/**
 * Whether this member may comment in the Channel now: by {@link mayCommentIn}, and in a
 * restricted one with a writer key covering a comment or, outside a Locked window, at the
 * read address.
 */
export function canCommentIn(control: FoldedControl | undefined, communityId: Uint8Array | undefined, channelIdHex: string | undefined, me: string | undefined, history?: GuestbookHistory): boolean {
  if (!control || !communityId || !channelIdHex || !me) return true;
  if (!mayCommentIn(control, me, channelIdHex)) return false;
  if (!ledgerLocked(control.writers?.get(channelIdHex))) return true;
  return usableWriter(control, communityId, channelIdHex, me, history, KIND_COMMENT) !== undefined;
}

/** Whether this member's reaction can reach readers: in a Locked Channel only on the writer key and a certificate covering it (CORD-03 §1). */
export function canReactIn(control: FoldedControl | undefined, communityId: Uint8Array | undefined, channelIdHex: string | undefined, me: string | undefined, history?: GuestbookHistory): boolean {
  if (!control || !communityId || !channelIdHex || !me) return true;
  if (!ledgerLocked(control.writers?.get(channelIdHex))) return true;
  return usableWriter(control, communityId, channelIdHex, me, history, KIND_REACTION) !== undefined;
}

/**
 * Why the composer is locked in this Channel, if it is (Vector `channelAllowsSend`,
 * `channelAwaitsWriterKey`): no Send Messages here, or a writer of a restricted
 * Channel whose key hasn't arrived yet.
 */
export function postLock(control: FoldedControl | undefined, communityId: Uint8Array | undefined, channelIdHex: string | undefined, me: string | undefined, history?: GuestbookHistory): "cant-send" | "key-pending" | undefined {
  if (!control || !communityId || !channelIdHex || !me) return undefined;
  if (!sendsIn(control, channelIdHex, me)) return "cant-send";
  return canPostIn(control, communityId, channelIdHex, me, history) ? undefined : "key-pending";
}

/**
 * Where a send of `kind` lands (Vector `send_group`): the read group, or, in a
 * restricted Channel, the live writer key signing with the read key encrypting,
 * plus the tags committing its writer epoch and certificate. Outside a Locked window
 * one who may comment but not post comments at the read address. Undefined when the
 * Channel takes the write only from writers and this member can't make it as one.
 */
export function sendTarget(
  read: GroupKey,
  kind: number,
  control: FoldedControl | undefined,
  communityId: Uint8Array,
  channelIdHex: string,
  me: string,
  history?: GuestbookHistory,
): { group: GroupKey; tags: string[][] } | undefined {
  const ledger = control?.writers?.get(channelIdHex);
  if (!control || !ledgerRestricted(ledger) || !ridesWriterAddress(kind, ledgerLocked(ledger))) return { group: read, tags: [] };
  const w = usableWriter(control, communityId, channelIdHex, me, history, kind);
  if (!w) return kind === KIND_COMMENT && !ledgerLocked(ledger) && mayCommentIn(control, me, channelIdHex) ? { group: read, tags: [] } : undefined;
  return { group: writerGroup(w, read), tags: writerTags(w.epoch, w.cert, w.scoped) };
}

/** The wrap key a writer at `w` sends with: its own signer, the read key's encryption. */
export function writerGroup(w: { sk: Uint8Array; pk: string }, read: GroupKey): GroupKey {
  return { sk: w.sk, pk: w.pk, get convKey() { return read.convKey; } };
}

/** The tags a write at a writer address carries (CORD-03 §1, Vector `with_writer_cert`): its whole certificate, else a scoped one. */
export function writerTags(epoch: number, cert?: string, scoped?: ScopedCert): string[][] {
  if (cert) return [["wepoch", String(epoch)], ["wcert", cert]];
  return [["wepoch", String(epoch)], ...(scoped ? [["rcert", scoped.cert, scoped.rights.toString()]] : [])];
}

/** The writer key that signed at `wepoch` in a Channel, when held: for re-sending what was sent there (Vector `writer_keys_at`). */
export function writerKeyAt(communityIdHex: string, channelIdHex: string, ledger: Ledger | undefined, wepoch: number): { sk: Uint8Array; pk: string } | undefined {
  const window = ledger ? writerWindows(ledger).find((w) => w.epoch === wepoch) : undefined;
  if (!window) return undefined;
  const secret = heldSecret(communityIdHex, channelIdHex, wepoch, window.pk);
  return secret ? channelWriterGroupKey(secret, hex32(channelIdHex), wepoch) : undefined;
}

/** What this member still needs for a restricted Channel's live writer epoch, if anything. */
export function writerNeeds(
  control: FoldedControl,
  communityId: Uint8Array,
  channelIdHex: string,
  me: string,
): { epoch: number; pk: string; key: boolean; cert: boolean; certifier: boolean } | undefined {
  const ledger = control.writers?.get(channelIdHex);
  const live = currentWriter(ledger);
  if (!ledger || !live) return undefined;
  const rights = rightsOf(control, me, channelIdHex, ledgerLocked(ledger));
  const key = (rights !== undefined || manages(control, me)) && !heldSecret(bytesToHex(communityId), channelIdHex, live.epoch, live.pk);
  const scoped = heldScopedCert(communityId, ledger, live.epoch, me);
  const covered = heldCert(communityId, ledger, live.epoch, me) !== undefined || (rights !== undefined && scoped !== undefined && rightsCover(scoped.rights, rights));
  const cert = rights !== undefined && certifierOf(ledger, live.epoch) !== undefined && !covered;
  // A manager takes the epoch's certifier too, so any of them can let a writer in.
  const certifier = manages(control, me) && certifierOf(ledger, live.epoch) !== undefined && !heldCertifier(bytesToHex(communityId), ledger, live.epoch);
  return key || cert || certifier ? { epoch: live.epoch, pk: live.pk, key, cert, certifier } : undefined;
}

/**
 * Take what the writer deliveries on a Channel's access plane hand this member
 * (Vector `collect_writers`): only those naming the ledger's address for the live
 * epoch, a certificate only if the epoch's certifier signed it, whoever carried it,
 * and a secret only if it derives to that address. Returns whether anything was taken.
 */
export async function adoptWriterDeliveries(
  deliveries: readonly ParsedDelivery[],
  control: FoldedControl,
  communityId: Uint8Array,
  channelIdHex: string,
  me: string,
  decrypt: (deliverer: string, wrapped: string) => Promise<string>,
): Promise<boolean> {
  // Not before the store warms: a record written from a cold read would replace the stored one.
  if (!(await writerKeysReady())) return false;
  const need = writerNeeds(control, communityId, channelIdHex, me);
  const ledger = control.writers?.get(channelIdHex);
  if (!need || !ledger) return false;
  const scopeHex = bytesToHex(writerScope(hex32(channelIdHex)));
  const named = deliveries.filter((d) => d.form === "access" && d.scopeIdHex === scopeHex && d.newEpoch === BigInt(need.epoch) && d.writer === need.pk);
  const id = heldId(bytesToHex(communityId), channelIdHex, need.epoch);
  // Only what this call took; merged into what is held at write time, since another
  // adoption may have stored a piece while this one awaited the signer.
  let next: HeldWriter = {};
  if (need.cert) {
    const cert = named.flatMap((d) => d.certs.filter(([w]) => w === me).map(([, c]) => c)).find((c) => verifyCert(communityId, ledger, need.epoch, me, c));
    if (cert) next = { ...next, cert };
    else {
      // The widest scoped certificate the certifier signed for this member, whoever carried it.
      const scoped = named
        .flatMap((d) => d.scoped.filter(([w]) => w === me).map(([, c, rights]) => ({ cert: c, rights })))
        .filter((c) => verifyScopedCert(communityId, ledger, need.epoch, me, c))
        .sort((a, b) => popcount(b.rights) - popcount(a.rights))[0];
      if (scoped) next = { ...next, rcert: scoped.cert, rights: scoped.rights.toString() };
    }
  }
  if (need.key) {
    const unopened: ParsedDelivery[] = [];
    let tried = false;
    outer: for (const d of named) {
      const locator = myLocator(d.deliverer, me, scopeHex, BigInt(need.epoch));
      for (const blob of d.blobs.filter((b) => b.locator.toLowerCase() === locator)) {
        const purpose = `writer:${channelIdHex}:${need.epoch}:${need.pk}`;
        if (refusedBefore(purpose, d.deliverer, blob.wrapped)) continue;
        tried = true;
        let plain: string | undefined;
        let awaitSigner = false;
        try {
          plain = await decrypt(d.deliverer, blob.wrapped);
        } catch (err) {
          // The signer gave nothing back (unreachable, declined, another account): said on the composer.
          unopened.push(mineOnly(d, me, blob));
          // A decline waits the hour; a failure is asked again once the signer answers something.
          awaitSigner = !isSignerDecline(err);
        }
        try {
          const secret = plain === undefined ? undefined : decodeWrappedKey(base64ToBytes(plain), hex32(scopeHex), BigInt(need.epoch));
          if (secret && channelWriterGroupKey(secret, hex32(channelIdHex), need.epoch).pk === need.pk) {
            next = { ...next, secret: bytesToHex(secret) };
            break outer;
          }
        } catch {
          // a junk blob never hides a later real one
        }
        noteRefused(purpose, d.deliverer, blob.wrapped, undefined, awaitSigner);
      }
    }
    const failedId = `${bytesToHex(communityId)}:${channelIdHex}`;
    if (next.secret || (tried && unopened.length === 0)) {
      if (undecrypted.delete(failedId)) notifyUndecrypted();
    } else if (unopened.length > 0) {
      undecrypted.set(failedId, { epoch: need.epoch, deliveries: unopened });
      notifyUndecrypted();
    }
  }
  if (need.certifier) {
    const named = certifierOf(ledger, need.epoch);
    const cscopeHex = bytesToHex(certifierScope(hex32(channelIdHex)));
    const offered = deliveries.filter((d) => d.form === "access" && d.scopeIdHex === cscopeHex && d.newEpoch === BigInt(need.epoch) && d.writer === named);
    outer: for (const d of offered) {
      const locator = myLocator(d.deliverer, me, cscopeHex, BigInt(need.epoch));
      for (const blob of d.blobs.filter((b) => b.locator.toLowerCase() === locator)) {
        const purpose = `certifier:${channelIdHex}:${need.epoch}:${named}`;
        if (refusedBefore(purpose, d.deliverer, blob.wrapped)) continue;
        try {
          const secret = decodeWrappedKey(base64ToBytes(await decrypt(d.deliverer, blob.wrapped)), hex32(cscopeHex), BigInt(need.epoch));
          if (bytesToHex(schnorr.getPublicKey(secret)) === named) {
            next = { ...next, certifier: bytesToHex(secret) };
            break outer;
          }
        } catch {
          // a junk blob never hides a later real one
        }
        noteRefused(purpose, d.deliverer, blob.wrapped);
      }
    }
  }
  if (Object.keys(next).length === 0) return false;
  held.set(id, { ...(held.get(id) ?? {}), ...next });
  return true;
}

/**
 * Writer key deliveries naming this member that the signer gave no plaintext for, per
 * Channel: the key has arrived, so the composer says the signer is what holds it, and a
 * click can ask again at once (Din prompts only right after a press) rather than in an hour.
 */
const undecrypted = new BoundedMap<string, { epoch: number; deliveries: ParsedDelivery[] }>({ name: "concord-writer-undecrypted", max: 64 });
const undecryptedListeners = new Set<() => void>();
let undecryptedSig = 0;

function notifyUndecrypted(): void {
  undecryptedSig++;
  for (const l of undecryptedListeners) l();
}

/** Of a delivery, only what this member's retry reads: its own blob and certificates. */
function mineOnly(d: ParsedDelivery, me: string, blob: ParsedDelivery["blobs"][number]): ParsedDelivery {
  return { ...d, blobs: [blob], certs: d.certs.filter(([w]) => w === me), scoped: d.scoped.filter(([w]) => w === me) };
}

export function subscribeUndecryptedWriterKeys(listener: () => void): () => void {
  undecryptedListeners.add(listener);
  return () => undecryptedListeners.delete(listener);
}

export function undecryptedWriterKeysSig(): number {
  return undecryptedSig;
}

/** Whether this member's key for the Channel's live writer epoch arrived and the signer didn't open it. */
export function writerKeyUndecrypted(control: FoldedControl | undefined, communityIdHex: string, channelIdHex: string): boolean {
  const live = currentWriter(control?.writers?.get(channelIdHex));
  return live !== undefined && undecrypted.get(`${communityIdHex}:${channelIdHex}`)?.epoch === live.epoch;
}

/** Put the deliveries the signer didn't open to it again, now. True once the key is held. */
export async function retryUndecryptedWriterKey(
  control: FoldedControl,
  communityId: Uint8Array,
  channelIdHex: string,
  me: string,
  decrypt: (deliverer: string, wrapped: string) => Promise<string>,
): Promise<boolean> {
  const entry = undecrypted.get(`${bytesToHex(communityId)}:${channelIdHex}`);
  const live = currentWriter(control.writers?.get(channelIdHex));
  if (!entry || !live || entry.epoch !== live.epoch) return false;
  for (const d of entry.deliveries) {
    for (const blob of d.blobs) forgetRefused(`writer:${channelIdHex}:${live.epoch}:${live.pk}`, d.deliverer, blob.wrapped);
  }
  await adoptWriterDeliveries(entry.deliveries, control, communityId, channelIdHex, me, decrypt);
  return heldSecret(bytesToHex(communityId), channelIdHex, live.epoch, live.pk) !== undefined;
}
