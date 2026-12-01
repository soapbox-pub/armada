/**
 * When each relay's socket last delivered a frame, for any subscription. A round
 * waiting on its first answer behind megabytes another subscription is still
 * receiving on the same socket is queued, not swallowed (see roundWatch).
 * Stamped per frame, so it does no more than a Map write.
 */

/** Last inbound frame (ms) by relay URL as the pool keys it; one entry per relay this session. */
const lastFrame = new Map<string, number>();

export function noteRelayFrame(url: string, now = Date.now()): void {
  lastFrame.set(url, now);
}

/** When `url`'s socket last delivered anything, or 0. */
export function relayFrameAt(url: string): number {
  return lastFrame.get(url) ?? 0;
}

/** For logout and tests. */
export function clearRelayActivity(): void {
  lastFrame.clear();
}
