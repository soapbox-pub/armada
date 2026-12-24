import { Capacitor } from "@capacitor/core";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";

import {
  desktopDecryptSecret,
  desktopEncryptSecret,
  isDesktop,
} from "@/lib/desktop";
import { LOGIN_STORAGE_KEY } from "@/lib/loginStorageKey";
import { persistableLogins } from "@/lib/memoryOnlyNsec";
import { perfMark } from "@/lib/perf";

import type { NLoginStorage } from "@nostrify/react/login";

/**
 * Login-state storage for `NostrLoginProvider` (holds nsecs): OS keystore on
 * Capacitor (migrating legacy localStorage copies), safeStorage-encrypted
 * localStorage on desktop, plain localStorage on the web.
 */

/**
 * Desktop storage envelope. A stored value is one of:
 *   `[]`                                   — signed out; plaintext by design
 *   `{"v":1,"enc":"safeStorage","data":…}` — signed in, encrypted at rest
 *   `[{…}]`                                — signed in, plaintext (legacy / no encryption)
 * `[]` must stay plaintext: the boot script in `index.html` tests `!== "[]"`
 * synchronously to decide whether to draw the splash crest.
 */
interface SecretEnvelope {
  v: 1;
  enc: "safeStorage";
  data: string;
}

/** Where undecryptable envelopes are parked (one, or an array) so a later write can't destroy them. */
const lockedKey = (key: string) => `${key}-locked`;
/** Parked logins opened while signed in, re-encrypted; the next read merges them. */
const recoveredKey = (key: string) => `${key}-recovered`;
/**
 * What the last read that worked decrypted. The list is rewritten at every launch,
 * and a key Chromium has just made reaches disk seconds after that: killed in
 * between, the rewrite can never be opened, and this is the copy that can.
 */
const previousKey = (key: string) => `${key}-previous`;
/** Pubkeys signed out while logins were parked: opening those must not bring them back. */
const droppedKey = (key: string) => `${key}-dropped`;

/** While signed in, how long after a read the parked logins are tried: past the launch's own work. */
const PARKED_RETRY_DELAY_MS = 20_000;

function parseEnvelope(raw: string): SecretEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
      (parsed as SecretEnvelope).enc === "safeStorage" &&
      typeof (parsed as SecretEnvelope).data === "string"
    ) {
      return parsed as SecretEnvelope;
    }
  } catch {
    // Not JSON — treat as opaque plaintext.
  }
  return null;
}

/** True for a value that holds no logins, and so needs no encryption. */
function isEmptyList(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length === 0;
  } catch {
    return false;
  }
}

interface StoredLogin {
  pubkey: string;
}

function parseLogins(value: string | null): StoredLogin[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((login): login is StoredLogin => typeof (login as StoredLogin | null)?.pubkey === "string")
      : [];
  } catch {
    return [];
  }
}

function readEnvelopes(storageKey: string): SecretEnvelope[] {
  const raw = localStorage.getItem(storageKey);
  if (raw === null) return [];
  const single = parseEnvelope(raw);
  if (single) return [single];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map((item) => parseEnvelope(JSON.stringify(item))).filter((item) => item !== null)
      : [];
  } catch {
    return [];
  }
}

function writeEnvelopes(storageKey: string, envelopes: SecretEnvelope[]): void {
  if (envelopes.length === 0) localStorage.removeItem(storageKey);
  else localStorage.setItem(storageKey, JSON.stringify(envelopes.length === 1 ? envelopes[0] : envelopes));
}

const readParked = (key: string) => readEnvelopes(lockedKey(key));
const writeParked = (key: string, parked: SecretEnvelope[]) => writeEnvelopes(lockedKey(key), parked);

/** Whether this device holds logins it could not decrypt. */
export function hasLockedLogins(key: string): boolean {
  try {
    return isDesktop() && readParked(key).length > 0;
  } catch {
    return false;
  }
}

/** Decrypt what parked envelopes can be: their logins, and which envelopes they came from. */
async function openParked(parked: SecretEnvelope[]): Promise<{ logins: StoredLogin[]; opened: Set<string> }> {
  const logins: StoredLogin[] = [];
  const opened = new Set<string>();
  for (const { data } of parked) {
    const plaintext = await desktopDecryptSecret(data);
    if (plaintext === null) continue;
    opened.add(data);
    logins.push(...parseLogins(plaintext));
  }
  return { logins, opened };
}

/** `value` plus the recovered logins it lacks, less any signed out or not allowed on disk. */
function mergeLogins(key: string, value: string | null, recovered: StoredLogin[]): string {
  const merged = parseLogins(value);
  const skip = new Set([...merged.map((login) => login.pubkey), ...readDropped(key)]);
  for (const login of recovered) {
    if (skip.has(login.pubkey)) continue;
    skip.add(login.pubkey);
    merged.push(login);
  }
  return persistableLogins(JSON.stringify(merged)) ?? "[]";
}

function readDropped(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(droppedKey(key)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((pubkey) => typeof pubkey === "string") : [];
  } catch {
    return [];
  }
}

/** The pubkeys each key's list last held, to tell a sign-out from a write. */
const lastPubkeys = new Map<string, string[]>();

/** Note who a write signs out, while there are logins still to be recovered. */
function noteDropped(key: string, value: string): void {
  const now = parseLogins(value).map((login) => login.pubkey);
  const gone = (lastPubkeys.get(key) ?? []).filter((pubkey) => !now.includes(pubkey));
  lastPubkeys.set(key, now);
  if (gone.length === 0) return;
  localStorage.removeItem(previousKey(key)); // It holds the account signed out.
  if (localStorage.getItem(lockedKey(key)) === null && localStorage.getItem(recoveredKey(key)) === null) return;
  localStorage.setItem(droppedKey(key), JSON.stringify([...new Set([...readDropped(key), ...gone])]));
}

/** The stored list itself. A null `value` with `locked` set is one that would not decrypt. */
async function readStored(key: string): Promise<{ value: string | null; locked?: SecretEnvelope }> {
  const raw = localStorage.getItem(key);
  if (raw === null) {
    perfMark("login.read done", "absent");
    return { value: null };
  }

  const envelope = parseEnvelope(raw);
  if (!envelope) {
    // Plaintext: upgrade in place only if encryption succeeds.
    if (!isEmptyList(raw)) {
      const ciphertext = await desktopEncryptSecret(raw);
      if (ciphertext) {
        const migrated: SecretEnvelope = { v: 1, enc: "safeStorage", data: ciphertext };
        localStorage.setItem(key, JSON.stringify(migrated));
        perfMark("login.read done", "migrated to safeStorage");
        return { value: raw };
      }
    }
    perfMark("login.read done", "localStorage (plaintext)");
    return { value: raw };
  }

  const plaintext = await desktopDecryptSecret(envelope.data);
  perfMark("login.read done", plaintext === null ? "locked" : "safeStorage");
  if (plaintext === null) return { value: null, locked: envelope };
  try {
    writeEnvelopes(previousKey(key), [envelope]);
  } catch {
    // best-effort
  }
  return { value: plaintext };
}

async function desktopGetItem(key: string): Promise<string | null> {
  const value = await readWithRecovery(key);
  lastPubkeys.set(key, parseLogins(value).map((login) => login.pubkey));
  return value;
}

async function readWithRecovery(key: string): Promise<string | null> {
  const { value, locked } = await readStored(key);
  try {
    const parked = readParked(key);
    if (locked) {
      // Undecryptable (key replaced, store reset, profile copied): likely the only
      // copy of the user's key, and the signed-out UI's next write would overwrite it.
      if (!parked.some(({ data }) => data === locked.data)) writeParked(key, [...parked, locked]);
    }

    const signedIn = parseLogins(value).length > 0;
    if (signedIn) {
      if (parked.length > 0) setTimeout(() => void recoverInBackground(key).catch(() => {}), PARKED_RETRY_DELAY_MS);
      return await mergeRecovered(key, value);
    }

    // Signed out, so nothing is worth more than the parked logins: wait for them.
    const candidates = [...parked, ...(locked ? readEnvelopes(previousKey(key)) : [])]
      .filter(({ data }) => data !== locked?.data);
    const { logins, opened } = await openParked(candidates);
    if (opened.size === 0) return value;
    const merged = mergeLogins(key, value, logins);
    // Stored before the parked copy goes.
    writeEnvelopes(previousKey(key), candidates.filter(({ data }) => opened.has(data)));
    await desktopSetItem(key, merged);
    settleParked(key, opened);
    return merged;
  } catch {
    return value; // Storage unavailable: the read itself still stands.
  }
}

/** Drop the opened envelopes, and the sign-out notes once nothing is left to recover. */
function settleParked(key: string, opened: Set<string>): void {
  writeParked(key, readParked(key).filter(({ data }) => !opened.has(data)));
  if (localStorage.getItem(lockedKey(key)) === null && localStorage.getItem(recoveredKey(key)) === null) {
    localStorage.removeItem(droppedKey(key));
  }
}

async function mergeRecovered(key: string, value: string | null): Promise<string | null> {
  const raw = localStorage.getItem(recoveredKey(key));
  const envelope = raw === null ? null : parseEnvelope(raw);
  if (!envelope) return value;
  const plaintext = await desktopDecryptSecret(envelope.data);
  if (plaintext === null) return value;
  const merged = mergeLogins(key, value, parseLogins(plaintext));
  await desktopSetItem(key, merged);
  localStorage.removeItem(recoveredKey(key));
  settleParked(key, new Set());
  return merged;
}

/**
 * Signed in, the running app owns the list and rewrites it whole, so logins
 * opened now wait under their own key for the next read to merge.
 */
async function recoverInBackground(key: string): Promise<void> {
  if (localStorage.getItem(recoveredKey(key)) !== null) return;
  const { logins, opened } = await openParked(readParked(key));
  if (opened.size === 0) return;
  const data = await desktopEncryptSecret(JSON.stringify(logins));
  // A logout meanwhile purged the parked copy, and these logins with it.
  if (!data || !readParked(key).some((envelope) => opened.has(envelope.data))) return;
  const envelope: SecretEnvelope = { v: 1, enc: "safeStorage", data };
  localStorage.setItem(recoveredKey(key), JSON.stringify(envelope));
  settleParked(key, opened);
}

async function desktopSetItem(key: string, value: string): Promise<void> {
  noteDropped(key, value);
  if (isEmptyList(value)) {
    localStorage.setItem(key, value);
    return;
  }

  const ciphertext = await desktopEncryptSecret(value);
  if (!ciphertext) {
    // No credential store: fall back to plaintext rather than break login.
    localStorage.setItem(key, value);
    return;
  }

  const envelope: SecretEnvelope = { v: 1, enc: "safeStorage", data: ciphertext };
  localStorage.setItem(key, JSON.stringify(envelope));
}

async function removeItem(key: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    localStorage.removeItem(key);
    localStorage.removeItem(previousKey(key));
    return;
  }
  try {
    await SecureStoragePlugin.remove({ key });
  } catch {
    // Absent already.
  }
  // A legacy copy there would be migrated back in on the next read.
  localStorage.removeItem(key);
}

export const secureStorage: NLoginStorage = {
  async getItem(key: string): Promise<string | null> {
    // NostrLoginProvider renders nothing until this resolves, so it's on the boot critical path.
    perfMark("login.read start", key);
    if (!Capacitor.isNativePlatform()) {
      if (isDesktop()) return desktopGetItem(key);
      const web = localStorage.getItem(key);
      perfMark("login.read done", "localStorage");
      return web;
    }

    try {
      const { value } = await SecureStoragePlugin.get({ key });
      perfMark("login.read done", "secure storage");
      return value;
    } catch {
      // Key not found in secure storage; check localStorage for migration.
      const legacy = localStorage.getItem(key);
      if (legacy !== null) {
        await SecureStoragePlugin.set({ key, value: legacy });
        localStorage.removeItem(key);
        perfMark("login.read done", "migrated from localStorage");
        return legacy;
      }
      perfMark("login.read done", "absent");
      return null;
    }
  },

  async setItem(key: string, value: string): Promise<void> {
    // Every write of the login list passes here (the provider rewrites it on each change),
    // so memory-only nsecs are filtered at the one choke point rather than deleted once.
    if (key === LOGIN_STORAGE_KEY) {
      const persisted = persistableLogins(value);
      if (persisted === null) return removeItem(key);
      // Something was kept off disk: so must the older copy of it be.
      if (persisted !== value && isDesktop()) localStorage.removeItem(previousKey(key));
      value = persisted;
    }
    if (!Capacitor.isNativePlatform()) {
      if (isDesktop()) return desktopSetItem(key, value);
      localStorage.setItem(key, value);
      return;
    }

    await SecureStoragePlugin.set({ key, value });
  },
};
