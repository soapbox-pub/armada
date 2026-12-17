/**
 * The app-wide {@link ArmadaDB} instance, chosen once before anything reads:
 *  - Android: native SQLite store (Kotlin engine), shared with the background
 *    notification service so events it receives are there on open.
 *  - iOS: same native store (Swift engine), in the App Group container so a
 *    notification extension can read it.
 *  - Desktop (Electron): `SqliteArmadaDB` in the main process, over a file in
 *    the per-app config dir (user-visible, portable).
 *  - A web page: IndexedDB, in a dedicated worker (`WorkerArmadaDB.ts`).
 *  - Everywhere else (the service worker, tests): IndexedDB on this thread.
 * Lazy singleton so non-React code shares connections and StrictMode can't open two.
 */
import { createElectronArmadaDB, hasElectronArmadaDB } from "./ElectronArmadaDB";
import { IndexedDBArmadaDB } from "./IndexedDBArmadaDB";
import { deleteIndexedDBArmadaDB } from "./indexedDBServer";
import { hasNativeArmadaDB, NativeArmadaDB } from "./NativeArmadaDB";
import { canRunArmadaDbWorker, createWorkerArmadaDB } from "./WorkerArmadaDB";

import type { ArmadaDB } from "./types";

/** Prefix for the IndexedDB databases the app-wide instance owns. */
export const ARMADA_DB_NAME = "armada";

/** Fixed tenant ids (the purge reads the durable registry but also deletes these). */
export const ARMADA_TENANTS = {
  /**
   * General event cache for server-independent events (see `mainEventStore.ts`).
   * NIP-29 lives in per-relay tenants instead (`nip29:<url>`, see `relayScope.ts`).
   */
  main: "main",
  /** Concord wraps parked by the native service for WebView decryption. */
  c2Park: "c2park",
  /**
   * Native service handoff queue awaiting wire ingest; drained by `WireSync`.
   * Mirrors `ArmadaDb.TENANT_SERVICE_QUEUE` in Kotlin.
   */
  serviceQueue: "svc",
} as const;

let instance: IndexedDBArmadaDB | NativeArmadaDB | undefined;

/** The app-wide database, opened on first use. Both native branches are a {@link NativeArmadaDB}. */
export function getArmadaDB(): ArmadaDB {
  if (!instance) {
    if (hasNativeArmadaDB()) instance = new NativeArmadaDB();
    else if (hasElectronArmadaDB()) instance = createElectronArmadaDB();
    else if (canRunArmadaDbWorker()) instance = createWorkerArmadaDB(ARMADA_DB_NAME, Object.values(ARMADA_TENANTS));
    else instance = new IndexedDBArmadaDB(ARMADA_DB_NAME);
  }
  return instance;
}

/**
 * Whether the app-wide database lives in a native store (SQLite on Android, iOS and
 * desktop). Only then is an `armada:` IndexedDB database a leftover nothing reads.
 * Asked positively: the web's worker store is a NativeArmadaDB too, over IndexedDB.
 */
export function armadaDBStoredNatively(): boolean {
  return hasNativeArmadaDB() || hasElectronArmadaDB();
}

/**
 * Fix the adapter to IndexedDB, for the Web Push service worker runtime
 * (`src/sw/pushRuntime.ts`), which shares the store with the page. Workers are
 * always the IndexedDB case (no push on Android/iOS/Electron).
 */
export function presetIndexedDBArmadaDB(): void {
  instance ??= new IndexedDBArmadaDB(ARMADA_DB_NAME);
}

/**
 * Close and delete every database the app-wide instance owns (logout purge).
 * Firefox lacks `indexedDB.databases()`, so the adapter's durable tenant
 * registry is primary. Connections must be closed first or deletes block.
 */
export async function purgeArmadaDB(): Promise<void> {
  // A native store is shared with a live background service: empty it, keep the
  // connection. The web worker's wipe deletes its databases and opens fresh ones.
  if (instance instanceof NativeArmadaDB) {
    await instance.wipe().catch(() => undefined);
    return;
  }

  if (typeof indexedDB === "undefined") {
    instance = undefined;
    return;
  }

  // The registry is on disk, so open even if this session never did.
  const db = instance ?? new IndexedDBArmadaDB(ARMADA_DB_NAME);
  instance = undefined;
  await deleteIndexedDBArmadaDB(db, ARMADA_DB_NAME, Object.values(ARMADA_TENANTS));
}
