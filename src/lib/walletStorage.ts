import { Capacitor } from "@capacitor/core";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";

import { desktopDecryptSecret, desktopEncryptSecret, isDesktop } from "@/lib/desktop";

/**
 * NWC wallet connections — SPENDING SECRETS: per-account, local only, never
 * synced. Logout paths must purge them even if other accounts remain.
 *
 * On Capacitor they live in the platform keystore (SecureStoragePlugin: the
 * Android Keystore, the iOS Keychain), and on the desktop in localStorage
 * encrypted by the shell's safeStorage (the OS credential store), as the
 * logins do (secureStorage.ts): one entry per account holding the
 * connections and the active one. A plaintext copy an older build left in
 * localStorage moves there on the first read and is deleted. The web keeps
 * them in localStorage.
 *
 * Both are asynchronous, so {@link loadWalletStorage} reads them once per
 * account into memory; {@link peekWalletStorage} answers from that copy (or
 * from localStorage, on the web) synchronously.
 */

/** One saved Nostr Wallet Connect (NIP-47) connection. */
export interface NWCConnection {
  /** The full nostr+walletconnect:// URI. SECRET — never synced, never rendered whole. */
  connectionString: string;
  /** User-facing label ("Alby Hub", "Coinos", …). */
  alias: string;
  /** ms timestamp, for stable ordering. */
  addedAt: number;
}

export interface WalletState {
  connections: NWCConnection[];
  active: string | null;
}

const EMPTY: WalletState = { connections: [], active: null };

/** localStorage keys: the web's home for them, and where older native builds left them. */
const connectionsKey = (pubkey: string) => `armada:nwc-connections:${pubkey}`;
const activeKey = (pubkey: string) => `armada:nwc-active:${pubkey}`;
/**
 * The secure entry: a JSON {@link WalletState}, in the keystore on Capacitor;
 * on the desktop, the localStorage key of its safeStorage envelope.
 */
const secureKey = (pubkey: string) => `armada:nwc:${pubkey}`;
/** Where an undecryptable desktop envelope is parked, so a later write can't destroy it. */
const lockedKey = (pubkey: string) => `${secureKey(pubkey)}-locked`;

const native = () => Capacitor.isNativePlatform();
/** Whether connections live in a secure store (asynchronous) rather than plain localStorage. */
const secure = () => native() || isDesktop();

/** `{"v":1,"enc":"safeStorage","data":…}`, the same envelope the desktop logins use. */
interface SecretEnvelope {
  v: 1;
  enc: "safeStorage";
  data: string;
}

function parseEnvelope(raw: string): SecretEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as SecretEnvelope | null;
    return parsed?.enc === "safeStorage" && typeof parsed.data === "string" ? parsed : null;
  } catch {
    return null;
  }
}

/** The secure entry's plaintext, or null when there is none (or it can't be decrypted). */
async function secureGet(pubkey: string): Promise<string | null> {
  if (native()) {
    try {
      return (await SecureStoragePlugin.get({ key: secureKey(pubkey) })).value;
    } catch {
      return null; // Absent (the plugin throws for a missing key).
    }
  }
  const raw = localStorage.getItem(secureKey(pubkey));
  if (raw === null) return unlockParked(pubkey);
  const envelope = parseEnvelope(raw);
  const plaintext = envelope ? await desktopDecryptSecret(envelope.data) : null;
  if (plaintext !== null) return plaintext;
  // Undecryptable (credential store reset, profile copied): park it rather than
  // let the next write overwrite what may be the only copy.
  try {
    if (localStorage.getItem(lockedKey(pubkey)) === null) localStorage.setItem(lockedKey(pubkey), raw);
    localStorage.removeItem(secureKey(pubkey));
  } catch { /* best-effort */ }
  return null;
}

/** A parked envelope's plaintext, once it opens. It stays parked: the next write stores it anew. */
async function unlockParked(pubkey: string): Promise<string | null> {
  const parked = localStorage.getItem(lockedKey(pubkey));
  const envelope = parked === null ? null : parseEnvelope(parked);
  return envelope ? desktopDecryptSecret(envelope.data) : null;
}

/** Write the secure entry; throws when the store can't take it. */
async function secureSet(pubkey: string, value: string): Promise<void> {
  if (native()) {
    await SecureStoragePlugin.set({ key: secureKey(pubkey), value });
    return;
  }
  const data = await desktopEncryptSecret(value);
  if (!data) throw new Error("No credential store to encrypt with");
  const envelope: SecretEnvelope = { v: 1, enc: "safeStorage", data };
  localStorage.setItem(secureKey(pubkey), JSON.stringify(envelope));
}

async function secureRemove(pubkey: string): Promise<void> {
  if (native()) {
    try {
      await SecureStoragePlugin.remove({ key: secureKey(pubkey) });
    } catch {
      // Absent already.
    }
    return;
  }
  try {
    localStorage.removeItem(secureKey(pubkey));
    localStorage.removeItem(lockedKey(pubkey));
  } catch { /* best-effort */ }
}

function validConnections(value: unknown): NWCConnection[] {
  return Array.isArray(value)
    ? value.filter((c): c is NWCConnection => typeof (c as NWCConnection | null)?.connectionString === "string")
    : [];
}

function readLocal(pubkey: string): WalletState {
  let connections: NWCConnection[] = [];
  let active: string | null = null;
  try {
    const raw = localStorage.getItem(connectionsKey(pubkey));
    connections = raw ? validConnections(JSON.parse(raw)) : [];
  } catch { /* unreadable: none */ }
  try {
    active = localStorage.getItem(activeKey(pubkey));
  } catch { /* none */ }
  return { connections, active };
}

function hasLocal(pubkey: string): boolean {
  try {
    return localStorage.getItem(connectionsKey(pubkey)) !== null || localStorage.getItem(activeKey(pubkey)) !== null;
  } catch {
    return false;
  }
}

function writeLocal(pubkey: string, connections: NWCConnection[], active: string | null): void {
  try {
    localStorage.setItem(connectionsKey(pubkey), JSON.stringify(connections));
    if (active) localStorage.setItem(activeKey(pubkey), active);
    else localStorage.removeItem(activeKey(pubkey));
  } catch {
    // Storage unavailable — connections survive for the session only.
  }
}

function removeLocal(pubkey: string): void {
  try {
    localStorage.removeItem(connectionsKey(pubkey));
    localStorage.removeItem(activeKey(pubkey));
  } catch { /* best-effort */ }
}

function parseSecure(raw: string): WalletState {
  try {
    const parsed = JSON.parse(raw) as Partial<WalletState> | null;
    return {
      connections: validConnections(parsed?.connections),
      active: typeof parsed?.active === "string" ? parsed.active : null,
    };
  } catch {
    return EMPTY;
  }
}

/** What each account's secure entry was last read or written as (Capacitor and desktop). */
const held = new Map<string, WalletState>();
const loading = new Map<string, Promise<WalletState>>();
/** Secure-store writes per account, in order, so a later write can't land under an earlier one. */
const queues = new Map<string, Promise<void>>();

function enqueue(pubkey: string, op: () => Promise<void>): Promise<void> {
  const next = (queues.get(pubkey) ?? Promise.resolve()).then(op).catch(() => {
    // Store unavailable: the connections hold for the session only.
  });
  queues.set(pubkey, next);
  return next;
}

async function readSecure(pubkey: string): Promise<WalletState> {
  // Behind any write still in flight, which is newer than what is stored.
  await queues.get(pubkey);
  const stored = await secureGet(pubkey);
  if (stored !== null) {
    // A stale localStorage copy beside it would only be read by an older build.
    if (hasLocal(pubkey)) removeLocal(pubkey);
    return parseSecure(stored);
  }
  if (!hasLocal(pubkey)) return EMPTY;
  // Migrate an older build's copy: into the secure store, and out of
  // localStorage only once the store holds it.
  const legacy = readLocal(pubkey);
  try {
    await secureSet(pubkey, JSON.stringify(legacy));
    removeLocal(pubkey);
  } catch {
    // Store unavailable: leave the copy where it is for the next launch.
  }
  return legacy;
}

/** An account's wallet connections, from the secure store on Capacitor and desktop (migrating localStorage). */
export function loadWalletStorage(pubkey: string): Promise<WalletState> {
  if (!secure()) return Promise.resolve(readLocal(pubkey));
  const known = held.get(pubkey);
  if (known) return Promise.resolve(known);
  let pending = loading.get(pubkey);
  if (!pending) {
    pending = readSecure(pubkey).then((state) => {
      // A write or clear while it read is newer than what it read.
      if (loading.get(pubkey) === pending && !held.has(pubkey)) held.set(pubkey, state);
      if (loading.get(pubkey) === pending) loading.delete(pubkey);
      return held.get(pubkey) ?? state;
    });
    loading.set(pubkey, pending);
  }
  return pending;
}

/**
 * An account's wallet connections if they can be had synchronously: always
 * on the web, and elsewhere once {@link loadWalletStorage} has read them.
 */
export function peekWalletStorage(pubkey: string | undefined): WalletState | undefined {
  if (!pubkey) return EMPTY;
  if (!secure()) return readLocal(pubkey);
  return held.get(pubkey);
}

export function writeWalletStorage(
  pubkey: string,
  connections: NWCConnection[],
  active: string | null,
): void {
  if (!secure()) {
    writeLocal(pubkey, connections, active);
    return;
  }
  const state: WalletState = { connections, active };
  held.set(pubkey, state);
  loading.delete(pubkey);
  void enqueue(pubkey, async () => {
    try {
      await secureSet(pubkey, JSON.stringify(state));
    } catch (e) {
      // A desktop shell with no credential store keeps them as the web does, rather than losing them.
      if (native()) throw e;
      writeLocal(pubkey, connections, active);
      return;
    }
    removeLocal(pubkey);
  });
}

/** Remove an account's wallet secrets (call whenever the account is removed). */
export function clearWalletStorage(pubkey: string): Promise<void> {
  removeLocal(pubkey);
  if (!secure()) return Promise.resolve();
  held.set(pubkey, EMPTY);
  loading.delete(pubkey);
  return enqueue(pubkey, async () => {
    await secureRemove(pubkey);
    removeLocal(pubkey);
  }).then(() => {
    // Gone from the store: a later session reads it afresh.
    if (held.get(pubkey) === EMPTY) held.delete(pubkey);
  });
}

/**
 * Forget the in-memory copies (logout's purge: they are spending secrets).
 * Writes already queued still land in order.
 */
export function clearWalletStorageMemory(): void {
  held.clear();
  loading.clear();
}

/** The wallet-service pubkey a NWC URI points at (its "host" part), or "". */
export function nwcWalletPubkey(uri: string): string {
  const match = uri.match(/^nostr\+?walletconnect:\/\/([0-9a-f]{64})/i);
  return match ? match[1].toLowerCase() : "";
}
