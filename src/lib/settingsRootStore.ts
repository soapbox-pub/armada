/**
 * Which settings root this device holds, and how a device gets one. The root
 * secret is decrypted ONCE per edition and kept in ArmadaDB KV, so later boots
 * re-derive every document key without asking the user's signer anything.
 * See `docs/settings-documents.md`.
 */

import type { NostrEvent, NostrFilter, NostrSigner } from "@nostrify/nostrify";

import type { ArmadaEventStore } from "@/contexts/EventStoreContext";
import { getArmadaDB } from "@/lib/db/armadaDB";
import { queryExplicitRelaysWithStatus, type RelayQueryClient } from "@/lib/nip65";
import type { NostrRumor } from "@/lib/nostrRumor";
import { publishSelfStateEvent } from "@/lib/selfStatePublish";
import { SETTINGS_DTAGS, SETTINGS_KIND } from "@/lib/settingsDocs";
import { clearSettingsKeyringMemo, generateSettingsRoot, settingsKeyring, type SettingsKeyring } from "@/lib/settingsKeys";
import {
  decodeSettingsRoot,
  encodeSettingsRoot,
  newestSettingsRoot,
  settingsRootDTag,
  settingsRootTags,
  SETTINGS_ROOT_KIND,
} from "@/lib/settingsRoot";
import { nowSecs } from "@/lib/relayClock";

const HELD_PREFIX = "nip78root:";
const PREVIOUS_PREFIX = "nip78root-prev:";
/** Roots that lost a creation race; their documents are folded like legacy ones. */
const MAX_PREVIOUS_ROOTS = 4;

interface HeldRoot {
  root: string;
  eventId?: string;
  createdAt?: number;
}

export interface SettingsKeys {
  keyring: SettingsKeyring | null;
  /** Keyrings of roots this device held before the current one won. */
  previous: SettingsKeyring[];
}

const heldMemo = new Map<string, HeldRoot | null>();
const previousMemo = new Map<string, string[]>();
const inflight = new Map<string, Promise<SettingsKeys>>();

export function settingsRootFilter(pubkey: string): NostrFilter {
  return { kinds: [SETTINGS_ROOT_KIND], authors: [pubkey], "#d": [settingsRootDTag()] };
}

async function loadHeld(pubkey: string): Promise<HeldRoot | null> {
  if (heldMemo.has(pubkey)) return heldMemo.get(pubkey)!;
  const value = await getArmadaDB().kv.get<HeldRoot>(HELD_PREFIX + pubkey).catch(() => undefined);
  const held = value && typeof value.root === "string" ? value : null;
  heldMemo.set(pubkey, held);
  return held;
}

async function loadPrevious(pubkey: string): Promise<string[]> {
  const held = previousMemo.get(pubkey);
  if (held) return held;
  const value = await getArmadaDB().kv.get<string[]>(PREVIOUS_PREFIX + pubkey).catch(() => undefined);
  const roots = Array.isArray(value) ? value.filter((root) => typeof root === "string") : [];
  previousMemo.set(pubkey, roots);
  return roots;
}

async function saveHeld(pubkey: string, held: HeldRoot): Promise<void> {
  const previous = heldMemo.get(pubkey);
  if (previous && previous.root !== held.root) {
    const roots = [previous.root, ...(await loadPrevious(pubkey)).filter((root) => root !== previous.root && root !== held.root)]
      .slice(0, MAX_PREVIOUS_ROOTS);
    previousMemo.set(pubkey, roots);
    await getArmadaDB().kv.set(PREVIOUS_PREFIX + pubkey, roots).catch(() => undefined);
  }
  heldMemo.set(pubkey, held);
  await getArmadaDB().kv.set(HELD_PREFIX + pubkey, held).catch(() => undefined);
}

async function keysFor(pubkey: string, root: string | undefined): Promise<SettingsKeys> {
  const previous = (await loadPrevious(pubkey)).filter((candidate) => candidate !== root);
  return {
    keyring: root ? settingsKeyring(root) : null,
    previous: previous.map(settingsKeyring),
  };
}

function isOlder(event: NostrRumor, held: HeldRoot): boolean {
  if (held.createdAt === undefined || held.eventId === undefined) return false;
  return event.created_at < held.createdAt
    || (event.created_at === held.createdAt && event.id > held.eventId);
}

/**
 * The root this device should use: the NIP-01 winner on disk, decrypted only
 * when it is an edition this device has not decrypted before. A root that loses
 * to another device's becomes a "previous" root rather than being forgotten.
 */
export async function resolveSettingsKeys(
  store: ArmadaEventStore,
  signer: NostrSigner,
  pubkey: string,
): Promise<SettingsKeys> {
  const held = await loadHeld(pubkey);
  let events: NostrRumor[] = [];
  try {
    events = await store.query([settingsRootFilter(pubkey)]);
  } catch {
    // Store unavailable: the held root is still the best answer.
  }
  const newest = newestSettingsRoot(events, pubkey);
  if (!newest || newest.id === held?.eventId || (held && isOlder(newest, held))) {
    return keysFor(pubkey, held?.root);
  }
  if (!signer.nip44) return keysFor(pubkey, held?.root);
  let root: string | undefined;
  try {
    root = decodeSettingsRoot(await signer.nip44.decrypt(pubkey, newest.content))?.root;
  } catch (error) {
    console.warn("Failed to decrypt the settings root:", error);
  }
  if (!root) return keysFor(pubkey, held?.root);
  await saveHeld(pubkey, { root, eventId: newest.id, createdAt: newest.created_at });
  return keysFor(pubkey, root);
}

/**
 * Whether this device holds the newest settings root on disk, or there is none:
 * only then were the documents it reads the account's. A root on disk it hasn't
 * opened (the signer hadn't answered) leaves them unread.
 */
export async function holdsNewestSettingsRoot(store: ArmadaEventStore, pubkey: string): Promise<boolean> {
  return (await newestSettingsRootKeyringId(store, pubkey)) !== undefined;
}

/**
 * The keyring id of the newest settings root on disk when this device holds it,
 * `null` when there is no root on disk, `undefined` when there is one it doesn't hold.
 */
export async function newestSettingsRootKeyringId(
  store: ArmadaEventStore,
  pubkey: string,
): Promise<string | null | undefined> {
  let events: NostrRumor[];
  try {
    events = await store.query([settingsRootFilter(pubkey)]);
  } catch {
    return undefined;
  }
  const newest = newestSettingsRoot(events, pubkey);
  if (!newest) return null;
  const held = await loadHeld(pubkey);
  return held?.eventId === newest.id ? settingsKeyring(held.root).id : undefined;
}

/** Whether this account already keeps Armada settings anywhere this device can see. */
async function syncEstablished(store: ArmadaEventStore, pubkey: string): Promise<boolean> {
  try {
    const legacy = await store.query([
      { kinds: [SETTINGS_KIND], authors: [pubkey], "#d": SETTINGS_DTAGS, limit: 1 },
    ]);
    return legacy.length > 0;
  } catch {
    return false;
  }
}

/** A relay pool that can both read and publish (NPool, or a test double). */
export interface SelfStateClient extends RelayQueryClient {
  relay(url: string): ReturnType<RelayQueryClient["relay"]> & {
    event(event: NostrEvent, opts: { signal: AbortSignal }): Promise<unknown>;
  };
}

export interface EnsureSettingsRootOptions {
  nostr: SelfStateClient;
  store: ArmadaEventStore;
  signer: NostrSigner;
  pubkey: string;
  /** The account's self-state relays: where the root is looked for and published. */
  relays: string[];
  /**
   * An explicit "Sync now". Otherwise a root is created only for an account
   * that already keeps Armada settings (see AGENTS.md on unsolicited publishes).
   */
  explicit?: boolean;
  /** Started once, right after a NEW root is published (the eager copy); awaited only when `explicit`. */
  onCreated?: (keys: SettingsKeys) => Promise<void>;
}

/**
 * The account's keys, creating its root if it has none. A root is minted only
 * after the account relays CONFIRM they hold none (every one of them, unless
 * `explicit`): replaceable, so a second root would orphan every document under
 * the first.
 */
export function ensureSettingsKeys(opts: EnsureSettingsRootOptions): Promise<SettingsKeys> {
  const running = inflight.get(opts.pubkey);
  if (running) return running;
  const run = ensure(opts).finally(() => inflight.delete(opts.pubkey));
  inflight.set(opts.pubkey, run);
  return run;
}

async function ensure(opts: EnsureSettingsRootOptions): Promise<SettingsKeys> {
  const { nostr, store, signer, pubkey, relays } = opts;
  const resolved = await resolveSettingsKeys(store, signer, pubkey);
  if (resolved.keyring) return resolved;
  if (!signer.nip44) throw new Error("Your signer cannot encrypt private settings");
  if (relays.length === 0) throw new Error("Add an account write relay before synchronizing private settings");
  if (!opts.explicit && !(await syncEstablished(store, pubkey))) {
    throw new Error("Settings sync has not been set up for this account");
  }

  const read = await queryExplicitRelaysWithStatus(
    nostr,
    relays,
    [settingsRootFilter(pubkey)],
    AbortSignal.timeout(8000),
  );
  if (read.answered.length === 0) throw new Error("No account relay answered the settings root read");
  const found = newestSettingsRoot(read.events.filter((event) => event.pubkey === pubkey), pubkey);
  if (found) {
    await store.event(found);
    const adopted = await resolveSettingsKeys(store, signer, pubkey);
    if (adopted.keyring) return adopted;
    throw new Error("The account's settings root could not be decrypted");
  }
  // A relay that didn't answer may hold the root: a new one would replace it, and
  // orphan every document under it. Only Sync now mints on a partial answer.
  if (!opts.explicit && read.failed.length > 0) {
    throw new Error("Not every account relay answered the settings root read");
  }

  const root = generateSettingsRoot();
  const event = await signer.signEvent({
    kind: SETTINGS_ROOT_KIND,
    content: await signer.nip44.encrypt(pubkey, encodeSettingsRoot({ v: 1, root })),
    tags: settingsRootTags(),
    created_at: nowSecs(),
  });
  if (event.pubkey !== pubkey) throw new Error("The signer returned a different account");
  // Held before publishing: a partial fan-out must not let this device mint a second root.
  await saveHeld(pubkey, { root, eventId: event.id, createdAt: event.created_at });
  const keys = await keysFor(pubkey, root);
  try {
    await publishSelfStateEvent(nostr, store, event, relays, { label: "settings root" });
  } catch (error) {
    // Queued or not, the root is held; the outbox (or the next Sync now) delivers it.
    console.warn("Settings root delivery incomplete:", error);
  }
  const copy = opts.onCreated?.(keys).catch((error) => console.warn("Settings migration incomplete:", error));
  // A non-explicit caller may be a serialized settings write, and the copy queues
  // a write to that same document, so awaiting it there would deadlock. Sync now
  // runs outside any such write and republishes over the copy, so it must land first.
  if (opts.explicit) await copy;
  return keys;
}

/** The decrypted root, for diagnostics and tests only. */
export async function heldSettingsRoot(pubkey: string): Promise<string | undefined> {
  return (await loadHeld(pubkey))?.root;
}

/** Logout: the KV copies go with ArmadaDB; these are the in-memory ones. */
export function clearSettingsRootMemory(): void {
  heldMemo.clear();
  previousMemo.clear();
  inflight.clear();
  clearSettingsKeyringMemo();
}
