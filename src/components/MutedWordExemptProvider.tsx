import { useMemo, type ReactNode } from "react";

import { MutedWordExemptContext, NO_ONE } from "@/contexts/MutedWordExemptContext";
import { useAppContext } from "@/hooks/useAppContext";
import { useFollowList } from "@/hooks/useFollowList";

/** Resolves who muted words pass over, once app-wide. Reads the follow list only while the setting and a word need it. */
export function MutedWordExemptProvider({ children }: { children: ReactNode }) {
  const { config } = useAppContext();
  const enabled = config.exemptFollowsFromMutedWords && config.mutedWords.length > 0;
  const follows = useFollowList(enabled).data?.pubkeys;
  const exempt = useMemo(() => (enabled && follows?.length ? new Set(follows) : NO_ONE), [enabled, follows]);
  return <MutedWordExemptContext.Provider value={exempt}>{children}</MutedWordExemptContext.Provider>;
}
