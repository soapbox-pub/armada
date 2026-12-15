import { useEffect } from "react";
import { useLocation } from "react-router-dom";

import { useDm17SyncCtx, queryDmRelay } from "@/hooks/useDm17";
import { useStableNavigate } from "@/hooks/useStableNavigate";
import { dmRouteParam } from "@/lib/dmConversation";
import { holdHotIds } from "@/lib/hotAuthors";
import { parseDmWrapRoute } from "@/lib/dmWrapRoute";
import { dmConvKey } from "@/lib/nip17/conversation";
import { DM_RUMOR_KINDS, KIND_DM_WRAP, openDmWrap, type Dm17Signer } from "@/lib/nip17/protocol";
import { chatRoute } from "@/lib/routes";

import type { NostrEvent } from "@nostrify/nostrify";

/** How long the inbox relays get to hand over the named wrap. */
const FETCH_TIMEOUT_MS = 15_000;

/**
 * `/dm?wrap=<id>` (a notification whose worker couldn't open the DM): fetch
 * that wrap from the inbox relays, open it with the user's signer and replace
 * the route with its conversation. One that can't be found or opened leaves
 * the DM list as it is.
 */
export function useOpenDmWrapRoute(enabled: boolean): void {
  const { search } = useLocation();
  const navigate = useStableNavigate();
  const ctx = useDm17SyncCtx();
  const wrapId = enabled ? parseDmWrapRoute(search) : undefined;
  const relayKey = ctx?.relays.join(",") ?? "";

  useEffect(() => {
    if (!wrapId || !ctx || ctx.relays.length === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const filter = { ids: [wrapId], kinds: [KIND_DM_WRAP], "#p": [ctx.self], limit: 1 };
    // On screen: it goes ahead of the boot's queued inbox pages.
    const releaseHot = holdHotIds([wrapId]);

    void (async () => {
      let wrap: NostrEvent | undefined;
      try {
        wrap = await Promise.any(ctx.relays.map(async (url) => {
          const [hit] = (await queryDmRelay(ctx.nostr, url, [filter], controller.signal))
            .filter((ev) => ev.id === wrapId);
          if (!hit) throw new Error("not here");
          return hit;
        }));
      } catch {
        return; // no relay holds it, or the read was abandoned
      } finally {
        clearTimeout(timer);
        releaseHot();
      }
      if (controller.signal.aborted) return;
      const opened = await openDmWrap(wrap, ctx.signer as Dm17Signer, ctx.self).catch(() => undefined);
      if (controller.signal.aborted || !opened || !DM_RUMOR_KINDS.includes(opened.kind)) return;
      navigate(chatRoute({ kind: "dm", peer: dmRouteParam(dmConvKey(opened.peers)) }), { replace: true });
    })();

    return () => {
      clearTimeout(timer);
      releaseHot();
      controller.abort();
    };
    // `ctx` is rebuilt per render of its inputs; its relays and account are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wrapId, relayKey, ctx?.self, navigate]);
}
