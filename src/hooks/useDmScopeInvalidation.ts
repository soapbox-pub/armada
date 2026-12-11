import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useStableCallback } from "@/hooks/useStableCallback";
import { dmThreadScope, onWireScopes } from "@/wire/bus";

/** A history walk rings its conversations many times a second; one re-read covers this long. */
const SETTLE_MS = 1_000;

/**
 * Re-run a query over stored DMs once messages land in one of `conversations`. The list shows a
 * new head ahead of its commit, and older history moves no head at all, so a key made of heads
 * alone would keep an answer read too early.
 */
export function useDmScopeInvalidation(queryKey: readonly unknown[], conversations: readonly string[]): void {
  const queryClient = useQueryClient();
  const enabled = conversations.length > 0;
  const touches = useStableCallback((scopes: ReadonlySet<string>) =>
    conversations.some((conversation) => scopes.has(dmThreadScope(conversation))));
  const invalidate = useStableCallback(() => void queryClient.invalidateQueries({ queryKey }));
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onWireScopes((scopes) => {
      if (timer !== undefined || !touches(scopes)) return;
      timer = setTimeout(() => {
        timer = undefined;
        invalidate();
      }, SETTLE_MS);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [enabled, touches, invalidate]);
}
