import { useNostr } from "@nostrify/react";
import { useCallback, useMemo } from "react";

import { effectiveDmRelays } from "@/contexts/AppContext";
import { inviteDeliveryRelays, recipientInboxRelays } from "@/concord/lib/inviteRelays";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDmRelayList } from "@/hooks/useDmRelayList";
import { useEventStore } from "@/hooks/useEventStore";
import { t } from "@/i18n";
import { withClientTag } from "@/lib/clientTag";
import { queryDm17Timer, writeDm17Rumors } from "@/lib/nip17/dm17Store";
import {
  buildDmRumor,
  dmChatTags,
  expirationOf,
  KIND_DM_CHAT,
  sealDmRumor,
  wrapDmSeal,
  type Dm17Signer,
} from "@/lib/nip17/protocol";
import { privateItemFits, privateItemMessage } from "@/lib/privateItem";
import { nowSecs } from "@/lib/relayClock";
import { markOwnWebPushEvent } from "@/lib/webPushState";

import type { NostrRumor } from "@/lib/nostrRumor";

/** Whether this login can send NIP-17 messages at all. */
export function useCanSendPrivately(): boolean {
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  return !!user?.signer.nip44 && !config.dmsDisabled;
}

/**
 * Send a theme or sticker pack to each recipient as its own 1:1 NIP-17 message
 * (`privateItem.ts`), gift-wrapped like any DM: a seal and wrap per recipient,
 * a self copy, and the rumor written to the local thread. Resolves to the
 * recipients that failed; seals are sequential (NIP-07 rejects concurrent signs).
 */
export function useSendPrivateItem() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { relays: publishedRelays } = useDmRelayList();
  const eventStore = useEventStore();

  const myRelays = useMemo(
    () => [...new Set([...effectiveDmRelays(config), ...publishedRelays])],
    [config, publishedRelays],
  );

  return useCallback(
    async (item: NostrRumor, recipients: readonly string[], note?: string): Promise<string[]> => {
      if (!user?.signer.nip44) {
        throw new Error(t({ id: "useSendPrivateItem.noNip44", defaultMessage: "This login can't send private messages." }));
      }
      if (!privateItemFits(item)) {
        throw new Error(t({ id: "useSendPrivateItem.tooLarge", defaultMessage: "This is too large to send privately." }));
      }
      const self = user.pubkey;
      const signer = user.signer as unknown as Dm17Signer;
      const { content, tags: itemTags } = privateItemMessage(item, note);
      const failed: string[] = [];

      for (const recipient of recipients) {
        try {
          // A disappearing conversation keeps its timer for this message too.
          const timer = await queryDm17Timer(self, [recipient]).catch(() => undefined);
          const expiresAt = timer ? nowSecs() + timer : undefined;
          const rumor = buildDmRumor({
            kind: KIND_DM_CHAT,
            content,
            tags: withClientTag(dmChatTags([recipient], { extraTags: itemTags, expiresAt })),
            pubkey: self,
          });

          // A failed lookup (`null`) is not "no inbox"; only `[]` falls back to the stock set.
          const inbox = await recipientInboxRelays(nostr, recipient);
          if (inbox === null) throw new Error("inbox lookup failed");
          const targets = [...new Set([...inviteDeliveryRelays(inbox), ...myRelays])];

          const wrap = await wrapDmSeal(await sealDmRumor(rumor, recipient, signer), recipient, { expiresAt });
          const wrapSelf = await wrapDmSeal(await sealDmRumor(rumor, self, signer), self, {
            expiresAt: expirationOf(rumor.tags),
          });

          // As in useDm17: the self wrap is stored before publishing so push and the
          // Android service recognise it as ours.
          await markOwnWebPushEvent(wrapSelf.id);
          await eventStore.then((s) => s.event(wrapSelf)).catch(() => undefined);
          if (myRelays.length > 0) {
            void nostr.group(myRelays).event(wrapSelf, { signal: AbortSignal.timeout(8000) }).catch(() => {});
          }

          await nostr.group(targets).event(wrap, { signal: AbortSignal.timeout(8000) });
          await writeDm17Rumors(self, [{
            rumorId: rumor.id,
            author: self,
            kind: rumor.kind,
            content: rumor.content,
            tags: rumor.tags,
            createdAt: rumor.created_at,
            peers: [recipient],
            wrapId: "",
          }]);
        } catch {
          failed.push(recipient);
        }
      }
      return failed;
    },
    [nostr, user, myRelays, eventStore],
  );
}
