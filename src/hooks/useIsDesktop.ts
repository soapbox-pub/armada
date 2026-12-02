import { useMediaQuery } from "@/hooks/useMediaQuery";

/** The `sidebar` breakpoint (tailwind.config.ts) for the multi-pane desktop layout. */
const DESKTOP_QUERY = "(min-width: 900px)";

/**
 * Reactive. E.g. auto-dive into a default channel on desktop but not on mobile, where it
 * would skip the channel list.
 */
export function useIsDesktop(): boolean {
  return useMediaQuery(DESKTOP_QUERY);
}
