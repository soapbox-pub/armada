import { memo, useSyncExternalStore } from "react";

import { useIntl } from "@/i18n";
import { agoClockNow, subscribeAgoClock } from "@/lib/agoClock";
import { shortTimeAgo, shortTimeAgoKey } from "@/lib/formatTime";

/**
 * {@link shortTimeAgo} that stays current: it re-renders when its own label
 * changes, and when the page is shown again, without touching its row.
 */
export const TimeAgo = memo(function TimeAgo({ timestamp }: { timestamp: number }) {
  useIntl(); // follow a language switch
  useSyncExternalStore(
    subscribeAgoClock,
    () => shortTimeAgoKey(timestamp, agoClockNow()),
    () => shortTimeAgoKey(timestamp, agoClockNow()),
  );
  return <>{shortTimeAgo(timestamp, agoClockNow())}</>;
});
