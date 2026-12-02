import { useCallback, useEffect, useRef, type CSSProperties } from "react";

import { APP_STAGE_SLOT_ATTR, appStageMaxFor, useColumnShare } from "@/components/chat/callStageLayout";

import { useApps } from "@/hooks/useApps";
import { appScopeKey, type AppScope } from "@/contexts/AppsContext";

/**
 * Top-of-chat slot the active app's stage portals into when an app is open in
 * *this* scope. Renders nothing otherwise.
 */
export function AppStageSlot({ scope }: { scope: AppScope }) {
  const { activeApp, registerAppStageSlot } = useApps();
  const ref = useRef<HTMLDivElement | null>(null);
  const [shareRef, share] = useColumnShare<HTMLDivElement>();
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      ref.current = node;
      shareRef(node);
    },
    [shareRef],
  );

  const active = Boolean(activeApp && appScopeKey(activeApp.scope) === appScopeKey(scope));

  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    return registerAppStageSlot(el);
  }, [active, registerAppStageSlot]);

  if (!active) return null;
  const max = appStageMaxFor(share.columnHeight, share.callPresent);
  return (
    <div
      ref={setRef}
      {...{ [APP_STAGE_SLOT_ATTR]: "" }}
      className="shrink-0"
      style={max === null ? undefined : ({ "--app-stage-max": `${max}px` } as CSSProperties)}
    />
  );
}
