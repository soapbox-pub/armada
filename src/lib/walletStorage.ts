import { Capacitor } from "@capacitor/core";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";

/**
 * NWC wallet connections — SPENDING SECRETS: per-account, local only, never
 * synced. Logout paths must purge them even if other accounts remain.
 *
 * On Capacitor they live in the platform keystore (SecureStoragePlugin: the
 * Android Keystore, the iOS Keychain), as the logins do (secureStorage.ts),
 * one entry per account holding the connections and the active one. A copy
 * an older build left in localStorage moves there on the first read and is
 * deleted. The web and desktop keep them in localStorage.
 *
 * The keystore is asynchronous, so {@link loadWalletStorage} reads it once
 * per account into memory; {@link peekWalletStorage} answers from that copy
 * (or from localStorage, off Capacitor) synchronously.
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
/** The keystore entry on Capacitor: a JSON {@link WalletState}. */
const secureKey = (pubkey: string) => `armada:nwc:${pubkey}`;

const native = () => Capacitor.isNativePlatform();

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

/** What each account's keystore entry was last read or written as (native only). */
const held = new Map<string, WalletState>();
const loading = new Map<string, Promise<WalletState>>();
/** Keystore writes per account, in order, so a later write can't land under an earlier one. */
const queues = new Map<string, Promise<void>>();

function enqueue(pubkey: string, op: () => Promise<void>): Promise<void> {
  const next = (queues.get(pubkey) ?? Promise.resolve()).then(op).catch(() => {
    // Keystore unavailable: the connections hold for the session only.
  });
  queues.set(pubkey, next);
  return next;
}

async function readNative(pubkey: string): Promise<WalletState> {
  // Behind any write still in flight, which is newer than what is stored.
  await queues.get(pubkey);
  let stored: string | null = null;
  try {
    stored = (await SecureStoragePlugin.get({ key: secureKey(pubkey) })).value;
  } catch {
    // Absent (the plugin throws for a missing key).
  }
  if (stored !== null) {
    // A stale localStorage copy beside it would only be read by an older build.
    if (hasLocal(pubkey)) removeLocal(pubkey);
    return parseSecure(stored);
  }
  if (!hasLocal(pubkey)) return EMPTY;
  // Migrate an older build's copy: into the keystore, and out of localStorage
  // only once the keystore holds it.
  const legacy = readLocal(pubkey);
  try {
    await SecureStoragePlugin.set({ key: secureKey(pubkey), value: JSON.stringify(legacy) });
    removeLocal(pubkey);
  } catch {
    // Keystore unavailable: leave the copy where it is for the next launch.
  }
  return legacy;
}

/** An account's wallet connections, from the keystore on Capacitor (migrating localStorage). */
export function loadWalletStorage(pubkey: string): Promise<WalletState> {
  if (!native()) return Promise.resolve(readLocal(pubkey));
  const known = held.get(pubkey);
  if (known) return Promise.resolve(known);
  let pending = loading.get(pubkey);
  if (!pending) {
    pending = readNative(pubkey).then((state) => {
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
 * off Capacitor, and on it once {@link loadWalletStorage} has read them.
 */
export function peekWalletStorage(pubkey: string | undefined): WalletState | undefined {
  if (!pubkey) return EMPTY;
  if (!native()) return readLocal(pubkey);
  return held.get(pubkey);
}

export function writeWalletStorage(
  pubkey: string,
  connections: NWCConnection[],
  active: string | null,
): void {
  if (!native()) {
    try {
      localStorage.setItem(connectionsKey(pubkey), JSON.stringify(connections));
      if (active) localStorage.setItem(activeKey(pubkey), active);
      else localStorage.removeItem(activeKey(pubkey));
    } catch {
      // Storage unavailable — connections survive for the session only.
    }
    return;
  }
  const state: WalletState = { connections, active };
  held.set(pubkey, state);
  loading.delete(pubkey);
  void enqueue(pubkey, async () => {
    await SecureStoragePlugin.set({ key: secureKey(pubkey), value: JSON.stringify(state) });
    removeLocal(pubkey);
  });
}

/** Remove an account's wallet secrets (call whenever the account is removed). */
export function clearWalletStorage(pubkey: string): Promise<void> {
  removeLocal(pubkey);
  if (!native()) return Promise.resolve();
  held.set(pubkey, EMPTY);
  loading.delete(pubkey);
  return enqueue(pubkey, async () => {
    try {
      await SecureStoragePlugin.remove({ key: secureKey(pubkey) });
    } catch {
      // Absent already.
    }
    removeLocal(pubkey);
  }).then(() => {
    // Gone from the keystore: a later session reads it afresh.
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
