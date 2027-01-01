import { useSyncExternalStore } from "react";

import { isBootGateOpen, onBootGateChange } from "@/lib/bootGate";

/** Reactive gate state, for mounting the deferred ingest drivers. */
export function useBootGateOpen(): boolean {
  return useSyncExternalStore(onBootGateChange, isBootGateOpen, isBootGateOpen);
}
