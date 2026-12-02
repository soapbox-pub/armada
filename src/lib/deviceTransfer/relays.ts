import { Capacitor } from "@capacitor/core";

import { RESCUE_RELAYS } from "@/lib/platform";

/**
 * Where two devices meet for a transfer. Neither side has the other's relay list (the
 * new one has no account yet), so both use the deployment's floor: the CORD stock set,
 * which shares jskitty.com, asia.vectorapp.io and relay.ditto.pub with Vector's own
 * transfer relays, or the deployment's relays when it names its own. Dialled only while
 * a transfer runs.
 */
export function transferRelays(): string[] {
  const native = Capacitor.isNativePlatform();
  return RESCUE_RELAYS.filter((url) => !native || /^wss:\/\//i.test(url));
}
