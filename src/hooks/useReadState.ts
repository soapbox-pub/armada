import { useCallback, useContext, useSyncExternalStore } from "react";

import {
  ReadStateContext,
  ReadStateStoreContext,
  type ReadStateMap,
  type ReadStateStore,
  channelReadKey,
  concordInviteReadKey,
  concordMentionReadKey,
  concordReadKey,
  concordThreadReadKey,
  nip29ThreadReadKey,
  dmReadKey,
} from "@/contexts/ReadStateContext";

export {
  channelReadKey,
  concordInviteReadKey,
  concordMentionReadKey,
  concordReadKey,
  concordThreadReadKey,
  nip29ThreadReadKey,
  dmReadKey,
};

/** Access per-conversation read-state (last-read timestamps). */
export function useReadState() {
  const ctx = useContext(ReadStateContext);
  if (!ctx) {
    throw new Error("useReadState must be used within a ReadStateProvider");
  }
  return ctx;
}

function useReadStateStore(): ReadStateStore {
  const store = useContext(ReadStateStoreContext);
  if (!store) {
    throw new Error("useReadStateSelect must be used within a ReadStateProvider");
  }
  return store;
}

/**
 * A slice of the read-state, re-rendering only when it changes. `select` must return a
 * primitive (a stamp, or a signature string over several), since it's compared by identity.
 */
export function useReadStateSelect<T extends string | number | boolean | undefined>(select: (map: ReadStateMap) => T): T {
  const store = useReadStateStore();
  const getSnapshot = useCallback(() => select(store.get()), [store, select]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/** One stamp (0 for none, or no key), re-rendering only when it moves. */
export function useLastRead(key: string | undefined): number {
  return useReadStateSelect(useCallback((map: ReadStateMap) => (key ? map[key] ?? 0 : 0), [key]));
}

/**
 * A signature over the stamps under `keys` that changes when any of them moves: a dep for
 * a memo that reads those stamps through {@link useReadStateActions}' `getLastRead`.
 */
export function useReadStampsSig(keys: readonly string[]): string {
  const keySig = keys.join("\n");
  return useReadStateSelect(useCallback((map: ReadStateMap) => {
    let sig = "";
    if (keySig) for (const key of keySig.split("\n")) sig += `${map[key] ?? 0},`;
    return sig;
  }, [keySig]));
}

/**
 * `markRead`, and `getLastRead` reading the latest state, both never changing identity
 * and subscribing to nothing: a reader whose output depends on a stamp also selects it
 * ({@link useLastRead}, {@link useReadStampsSig}, {@link useReadStateSelect}), or it goes
 * stale when the stamp moves.
 */
export function useReadStateActions(): Pick<ReadStateStore, "markRead" | "getLastRead"> {
  return useReadStateStore();
}

/** The read-state as it stands, read when called; never changes identity and subscribes to nothing. */
export function useReadStateGetter(): () => ReadStateMap {
  return useReadStateStore().get;
}
