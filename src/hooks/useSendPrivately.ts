import { useCallback } from "react";

import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useStableNavigate } from "@/hooks/useStableNavigate";
import { useToast } from "@/hooks/useToast";
import { t } from "@/i18n";
import { privateItemFits, privateItemMessage } from "@/lib/privateItem";
import { stashShare } from "@/lib/shareTarget";

import type { NostrRumor } from "@/lib/nostrRumor";

/** Whether this login can send NIP-17 messages at all. */
export function useCanSendPrivately(): boolean {
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  return !!user?.signer.nip44 && !config.dmsDisabled;
}

/**
 * Stage a theme or sticker pack (`privateItem.ts`) in a direct message picked in
 * the share picker, which offers only DMs for it. Nothing is sent from here: it
 * waits in that conversation's composer, and goes out through its own send.
 */
export function useSendPrivately(): (item: NostrRumor) => void {
  const navigate = useStableNavigate();
  const { toast } = useToast();
  return useCallback((item: NostrRumor) => {
    if (!privateItemFits(item)) {
      toast({ title: t({ id: "useSendPrivately.tooLarge", defaultMessage: "This is too large to send privately." }), variant: "destructive" });
      return;
    }
    const { content, tags } = privateItemMessage(item);
    stashShare({ text: content, files: [], tags }, null);
    navigate("/share");
  }, [navigate, toast]);
}
