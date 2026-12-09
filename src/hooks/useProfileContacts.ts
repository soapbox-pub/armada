import { useEffect } from "react";

import { addProfileContacts } from "@/sync/profileSync";

/** Look for these people's profiles beyond our relays while mounted: for DM peers, never a roster. */
export function useProfileContacts(pubkeys: readonly string[]): void {
  const key = pubkeys.join(",");
  useEffect(() => (key ? addProfileContacts(key.split(",")) : undefined), [key]);
}
