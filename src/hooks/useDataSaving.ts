import { useSyncExternalStore } from "react";

import { isDataSaving, onDataSavingChange } from "@/lib/dataSaver";

/** Whether data saver is in effect now (`lib/dataSaver.ts`); follows the connection in `metered` mode. */
export function useDataSaving(): boolean {
  return useSyncExternalStore(onDataSavingChange, isDataSaving);
}
