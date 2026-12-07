import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

import { queryExplicitRelaysWithStatus, uniqueRelayUrls } from "@/lib/nip65";
import { SETTINGS_KIND, settingsDTag, type SettingsDocName } from "@/lib/settingsDocs";
import type { SettingsKeyring } from "@/lib/settingsKeys";
import { settingsRootDTag } from "@/lib/settingsRoot";
import { newestSettingsRootKeyringId } from "@/lib/settingsRootStore";
import { CONFIG_KEYS_BY_DOC, type ConfigDocName } from "@/lib/syncedConfig";

import type { ArmadaEventStore } from "@/contexts/EventStoreContext";

type RelayClient = Parameters<typeof queryExplicitRelaysWithStatus>[0];

/** The documents a device publishes whole: `useConfigDocSync`'s, and the read state. */
export const PROVEN_SETTINGS_DOCS: readonly SettingsDocName[] = [
  ...(Object.keys(CONFIG_KEYS_BY_DOC) as ConfigDocName[]),
  "read-state",
  "read-state-recent",
];

/**
 * Read every copy of {@link PROVEN_SETTINGS_DOCS} — the root, and each document
 * both account-signed (legacy) and under the root this device holds — from every
 * account relay, storing what is found. One filter per document, each `limit: 1`:
 * relays that keep old editions answer a broad filter with its newest few events,
 * which a busy document fills. Asked in two REQs, the account's and the root's,
 * to stay under relays' filters-per-REQ caps.
 *
 * "complete" only when each relay answered both and the read was made with the
 * keys of the newest root then on disk (or there is none): a document still
 * absent from the store is then absent from the account (`settingsReadAuthority.ts`).
 * A root opened while the read was out leaves the documents under it unread.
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
  const reads: NostrFilter[][] = [
    [own(settingsRootDTag()), ...PROVEN_SETTINGS_DOCS.map((name) => own(settingsDTag(name)))],
    ...(keyring
      ? [PROVEN_SETTINGS_DOCS.map((name): NostrFilter => {
        const doc = keyring.settings[name];
        return { kinds: [SETTINGS_KIND], authors: [doc.pubkey], "#d": [doc.d], limit: 1 };
      })]
      : []),
  ];
  let answered = true;
  for (const filters of reads) {
    const read = await queryExplicitRelaysWithStatus(nostr, expected, filters, signal);
    await Promise.allSettled(read.events.map((event: NostrEvent) => store.event(event)));
    if (read.failed.length > 0 || read.answered.length !== expected.length) answered = false;
  }
  if (!answered) return "unknown";
  return (await newestSettingsRootKeyringId(store, pubkey)) === (keyring?.id ?? null) ? "complete" : "unknown";
}
