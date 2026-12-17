import { describe, expect, it } from "vitest";

import { floodClusters, floodVerdict, quarantinedIn } from "@/concord/lib/floodCluster";
import { KIND_MESSAGE } from "@/concord/lib/kinds";

import type { OpenedChat } from "@/concord/lib/chat";

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
let seq = 0;
function msg(author: string, content: string, ms: number): OpenedChat {
  seq++;
  return {
    rumorId: seq.toString(16).padStart(64, "0"),
    author,
    kind: KIND_MESSAGE,
    content,
    ms,
    createdAt: Math.floor(ms / 1000),
    epoch: 0,
    tags: [],
    channelIdHex: "c".repeat(64),
  } as unknown as OpenedChat;
}
const key = (i: number) => i.toString(16).padStart(64, "a");
const SPAM = "buy cheap followers here now";

/** Eight copies of one pitch inside a minute, from `authors` in turn. */
function wall(at: number, authors: string[]): OpenedChat[] {
  return Array.from({ length: 8 }, (_, i) => msg(authors[i % authors.length], SPAM, at + i * 5_000));
}

/** Ordinary chatter between regulars, one line a minute. */
function chatter(at: number, n: number): OpenedChat[] {
  const lines = ["morning all", "anyone tried the new build", "yes it works for me", "nice, thanks", "back later"];
  return Array.from({ length: n }, (_, i) => msg(key(90 + (i % 3)), `${lines[i % lines.length]} ${"x".repeat(i)}`, at + i * 60_000));
}

describe("flood verdict across quiet stretches", () => {
  it("folds a flood in every stretch without sweeping what its author said between them", () => {
    const spammer = key(1);
    const between = msg(spammer, "sorry about earlier, what is this channel about", T0 + DAY);
    const batch = [...chatter(T0 - DAY, 5), ...wall(T0, [spammer]), between, ...wall(T0 + 2 * DAY, [spammer])];
    const flagged = floodClusters(batch);
    for (const m of batch) if (m.content === SPAM) expect(flagged.has(m.rumorId)).toBe(true);
    expect(flagged.has(between.rumorId)).toBe(false);
  });

  it("judges an arrival burst opening a stretch that has history before it", () => {
    const history = chatter(T0 - DAY, 5);
    const lines = [
      "check my profile", "great channel", "who runs this place", "first time here", "love the vibe",
      "where are the mods", "new to nostr", "greetings everyone", "just joined", "what is armada",
    ];
    const burst = lines.map((line, i) => msg(key(10 + i), line, T0 + i * 5_000));
    const flagged = floodClusters([...history, ...burst]);
    expect(burst.every((m) => flagged.has(m.rumorId))).toBe(true);
    // The same burst as the whole batch has nothing before it to judge against.
    expect(floodClusters(burst).size).toBe(0);
  });

  it("re-judges a later stretch when an older page shows its authors spoke before it", () => {
    const crowd = [key(20), key(21), key(22)];
    const newer = [...chatter(T0 - 2 * 3_600_000, 3), ...wall(T0, crowd)];
    // Three keys first heard in the wall read as strangers, so it folds.
    expect(floodVerdict(newer).flagged.size).toBe(8);
    // An older page: the same three were talking a day earlier, so three familiar
    // authors repeating a line is a conversation.
    const older = crowd.map((a, i) => msg(a, `older remark ${"y".repeat(i + 1)}`, T0 - DAY + i * 60_000));
    expect(floodVerdict([...older, ...newer]).flagged.size).toBe(0);
  });

  it("answers the same from its cached stretches as from a cold judgement", () => {
    const stretches = [0, 1, 2, 3].map((d) => [
      ...chatter(T0 + d * DAY, 4),
      ...wall(T0 + d * DAY + 600_000, d % 2 ? [key(30 + d)] : [key(40), key(41), key(42)]),
    ]);
    const newest = stretches.slice(2).flat();
    const all = stretches.flat();
    floodVerdict(newest, { self: key(90) });
    floodVerdict(all, { self: key(90) });
    const again = floodVerdict(all, { self: key(90) });
    // Fresh objects miss every cache entry.
    const cold = floodVerdict(all.map((m) => ({ ...m })), { self: key(90) });
    expect([...again.flagged].sort()).toEqual([...cold.flagged].sort());
    expect(cold.flagged.size).toBeGreaterThan(0);
    // Callers add to the set they get back; that must not reach the cache.
    again.flagged.add("x");
    expect(floodVerdict(all, { self: key(90) }).flagged.has("x")).toBe(false);
  });
});

describe("badge quarantine with the store's first-seen context", () => {
  // Eight regulars talk, go quiet for 20 minutes, then nine OTHER regulars carry the
  // channel. In a window alone the second crowd arrives together and drowns it.
  const morning = Array.from({ length: 8 }, (_, i) => key(200 + i));
  const evening = Array.from({ length: 9 }, (_, i) => key(300 + i));
  const words = ("relay build android invite keys voice call release notes settings export login server channel bridge update " +
    "desktop mobile sync message badge thread reply emoji upload image video link moderator role theme wallet bug fix crash slow " +
    "works broken weird today yesterday tonight later soon maybe think know guess saw tried tested pushed").split(" ");
  let r = 7;
  const next = () => {
    r = (r + 0x6d2b79f5) | 0;
    let t = Math.imul(r ^ (r >>> 15), 1 | r);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % words.length;
  };
  const line = (i: number) => (i % 3 === 0 ? ["lol", "nice", "+1", "yep", "same"][i % 5] : Array.from({ length: 6 + (i % 9) }, next).map((k) => words[k]).join(" "));
  const am = Array.from({ length: 40 }, (_, i) => msg(morning[i % morning.length], line(i), T0 + i * 60_000));
  const pm = Array.from({ length: 90 }, (_, i) => msg(evening[(i * 5) % evening.length], line(100 + i), T0 + 60 * 60_000 + i * 20_000));
  const batch = [...am, ...pm];
  const regulars = new Map([...morning, ...evening].map((a, i) => [a, T0 - DAY + i * 60_000] as const));

  it("reads a crowd resuming after a lull as a cohort from the window alone", () => {
    const flagged = quarantinedIn(batch, key(1));
    expect(pm.some((m) => flagged.has(m.rumorId))).toBe(true);
  });

  it("folds none of it once first-seen shows the crowd as regulars", () => {
    const flagged = quarantinedIn(batch, key(1), undefined, undefined, { firstSeen: regulars, establishedSinceMs: T0 - DAY });
    expect(flagged.size).toBe(0);
  });

  it("still folds a cohort of genuinely new keys with that context", () => {
    const newcomers = Array.from({ length: 9 }, (_, i) => key(400 + i));
    const raid = Array.from({ length: 90 }, (_, i) => msg(newcomers[(i * 5) % newcomers.length], line(300 + i), T0 + 60 * 60_000 + i * 20_000));
    const flagged = quarantinedIn([...am, ...raid], key(1), undefined, undefined, { firstSeen: new Map(morning.map((a) => [a, T0 - DAY] as const)), establishedSinceMs: T0 - DAY });
    expect(raid.some((m) => flagged.has(m.rumorId))).toBe(true);
  });
});
