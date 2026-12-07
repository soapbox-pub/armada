import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

import { queryExplicitRelaysWithStatus, uniqueRelayUrls } from "@/lib/nip65";
import { SETTINGS_KIND, settingsDTag } from "@/lib/settingsDocs";
import type { SettingsKeyring } from "@/lib/settingsKeys";
import { settingsRootDTag } from "@/lib/settingsRoot";
import { newestSettingsRootKeyringId } from "@/lib/settingsRootStore";
import { CONFIG_KEYS_BY_DOC, type ConfigDocName } from "@/lib/syncedConfig";

import type { ArmadaEventStore } from "@/contexts/EventStoreContext";

type RelayClient = Parameters<typeof queryExplicitRelaysWithStatus>[0];

const CONFIG_DOCS = Object.keys(CONFIG_KEYS_BY_DOC) as ConfigDocName[];

/**
 * Read every copy of the documents `useConfigDocSync` publishes — the root, and
 * each document both account-signed (legacy) and under the root this device
 * holds — from every account relay, storing what is found. One filter per
 * document, each `limit: 1`: relays that keep old editions answer a broad filter
 * with its newest few events, which a busy document fills.
 *
 * "complete" only when each relay answered and the read was made with the keys of
 * the newest root then on disk (or there is none): a document still absent from
 * the store is then absent from the account (`settingsReadAuthority.ts`). A root
 * opened while the read was out leaves the documents under it unread.
 */
export async function proveSettingsRead(
  nostr: RelayClient,
  store: ArmadaEventStore,
  pubkey: string,
  relays: string[],
  keyring: Pick<SettingsKeyring, "settings" | "id"> | null,
  signal: AbortSignal,
): Promise<"complete" | "unknown"> {
  const expected = uniqueRelayUrls(relays);
  if (expected.length === 0) return "unknown";
  const own = (d: string): NostrFilter => ({ kinds: [SETTINGS_KIND], authors: [pubkey], "#d": [d], limit: 1 });
  const filters: NostrFilter[] = [
    own(settingsRootDTag()),
    ...CONFIG_DOCS.map((name) => own(settingsDTag(name))),
    ...(keyring
      ? CONFIG_DOCS.map((name): NostrFilter => {
        const doc = keyring.settings[name];
        return { kinds: [SETTINGS_KIND], authors: [doc.pubkey], "#d": [doc.d], limit: 1 };
      })
      : []),
  ];
  const read = await queryExplicitRelaysWithStatus(nostr, expected, filters, signal);
  await Promise.allSettled(read.events.map((event: NostrEvent) => store.event(event)));
  if (read.failed.length > 0 || read.answered.length !== expected.length) return "unknown";
  return (await newestSettingsRootKeyringId(store, pubkey)) === (keyring?.id ?? null) ? "complete" : "unknown";
}
