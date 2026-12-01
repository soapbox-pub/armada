/**
 * A week of writer rotations in a community, minute by minute, under two duty rules:
 *
 *  presence  (today) a member counts as served once a blob sits at their locator.
 *  receipts  a member who holds the live key says so (an encrypted receipt); a manager
 *            online re-delivers a fresh blob to anyone without one an hour after.
 *
 * Members open the app at random (sessions), and only collect while open. Injected:
 * transient failures (a signer timeout, a read that timed out: retried, and a failed
 * signer refused for an hour as blobOnce does), bad blobs (a delivery that never opens
 * for that member: only a fresh one helps), and local blocks (state on the device
 * refuses the key: nothing delivered helps, but a missing receipt shows it).
 */

export interface FeedbackOpts {
  members: number;
  days: number;
  rotationEveryH: number;
  /** Mean hours between a member's sessions, and a session's length in minutes. */
  sessionGapH: number;
  sessionMin: number;
  /** Mean hours between some manager being online to run duties. */
  managerGapH: number;
  pTransient: number;
  pBadBlob: number;
  pLocalBlock: number;
  /** Bytes a receipt costs to publish once, and a re-delivery to one member. */
  receiptBytes: number;
  redeliveryBytes: number;
  seed: number;
}

export interface FeedbackResult {
  rule: "presence" | "receipts";
  /** Median minutes from a rotation to the member holding a usable key, over member-rotations that got one. */
  medianUnlockMin: number;
  p95UnlockMin: number;
  /** Share of member-rotations never unlocked before the next rotation, the member having opened the app meanwhile. */
  stuckWhileUsing: number;
  /** Share never unlocked because the member never opened the app: no rule changes these. */
  neverOpened: number;
  /** Re-deliveries made to members who were simply offline: churn a receipt cannot tell from a fault. */
  redeliveriesToOffline: number;
  /** Share of session-minutes a member spent unable to post. */
  blockedSessionShare: number;
  redeliveries: number;
  extraKB: number;
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export function simulateFeedback(rule: FeedbackResult["rule"], o: FeedbackOpts): FeedbackResult {
  const rand = rng(o.seed);
  const minutes = o.days * 1440;
  const rotEvery = o.rotationEveryH * 60;
  const expo = (meanMin: number) => -Math.log(1 - rand()) * meanMin;
  const unlocks: number[] = [];
  let stuckUsing = 0;
  let neverOpened = 0;
  let toOffline = 0;
  let memberRotations = 0;
  let blockedMin = 0;
  let sessionMin = 0;
  let redeliveries = 0;
  let receipts = 0;

  // Manager duty passes, shared by every member.
  const dutyAt: number[] = [];
  for (let t = expo(o.managerGapH * 60); t < minutes; t += expo(o.managerGapH * 60)) dutyAt.push(t);

  for (let m = 0; m < o.members; m++) {
    const sessions: Array<[number, number]> = [];
    for (let t = expo(o.sessionGapH * 60); t < minutes; t += expo(o.sessionGapH * 60)) sessions.push([t, t + o.sessionMin]);
    const online = (t: number) => sessions.some(([a, b]) => t >= a && t < b);
    for (let r = 0; r * rotEvery < minutes; r++) {
      const start = r * rotEvery;
      const end = Math.min(minutes, start + rotEvery);
      memberRotations++;
      const localBlock = rand() < o.pLocalBlock;
      let blobBad = rand() < o.pBadBlob;
      let refusedUntil = -1;
      let unlockedAt: number | undefined;
      let lastDelivery = start;
      let dutyIdx = dutyAt.findIndex((d) => d >= start);
      let opened = false;
      let redelivered = 0;
      for (let t = start; t < end; t++) {
        const on = online(t);
        if (on) {
          sessionMin++;
          opened = true;
        }
        if (unlockedAt === undefined && on && t >= refusedUntil) {
          // One collection attempt a minute while open (production reads on a minute's interval).
          if (rand() < o.pTransient) refusedUntil = t + 60;
          else if (!blobBad && !localBlock) unlockedAt = t;
        }
        if (unlockedAt === undefined && on) blockedMin++;
        if (rule === "receipts" && dutyIdx >= 0 && dutyIdx < dutyAt.length && dutyAt[dutyIdx] <= t) {
          dutyIdx++;
          if (unlockedAt === undefined && t - lastDelivery >= 60) {
            redeliveries++;
            redelivered++;
            lastDelivery = t;
            blobBad = rand() < o.pBadBlob;
            refusedUntil = -1;
          }
        }
      }
      if (unlockedAt !== undefined) {
        unlocks.push(unlockedAt - start);
        receipts++;
      } else if (opened) stuckUsing++;
      else {
        neverOpened++;
        toOffline += redelivered;
      }
    }
  }
  unlocks.sort((a, b) => a - b);
  const q = (p: number) => unlocks[Math.min(unlocks.length - 1, Math.floor(p * unlocks.length))] ?? NaN;
  return {
    rule,
    medianUnlockMin: q(0.5),
    p95UnlockMin: q(0.95),
    stuckWhileUsing: stuckUsing / memberRotations,
    neverOpened: neverOpened / memberRotations,
    redeliveriesToOffline: toOffline,
    blockedSessionShare: sessionMin ? blockedMin / sessionMin : 0,
    redeliveries,
    extraKB: Math.round(((rule === "receipts" ? receipts * o.receiptBytes : 0) + redeliveries * o.redeliveryBytes) / 1024),
  };
}
