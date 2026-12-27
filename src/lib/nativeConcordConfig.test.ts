import { describe, expect, it } from "vitest";

import { encodeNativeConcordConfig, nativeConcordRelays, type NativeConcordConfig, type ResolvedConcordSub } from "@/lib/nativeConcordConfig";
import { concordSubsFixture } from "@/test/concordSubsFixture";

/** What the service resolves per stream address, from either shape. */
interface StreamView {
  community: string; communityName: string; channel: string; channelName: string;
  relays: string[]; epoch: string; convKey: string; wepoch?: string; mentionOnly: boolean;
  banned: string[]; mentionEveryoneAuthors: string[]; mentionEveryoneAnyone: boolean;
  roleMentions?: unknown; roleMentionAuthors?: string[]; sendDenied?: string[];
  postAuthors?: string[]; reactDenied?: string[]; reactors?: string[]; commentDenied?: string[]; commenters?: string[];
  timeouts?: unknown; nicknames?: unknown; joinedAtMs?: number; image?: unknown; timerSecs: number;
}

function fromSubs(subs: ResolvedConcordSub[]): Map<string, StreamView> {
  const out = new Map<string, StreamView>();
  for (const s of subs) for (const st of s.streams) {
    out.set(st.pk, {
      community: s.communityId, communityName: s.communityName, channel: s.channelId, channelName: s.channelName,
      relays: s.relays, epoch: st.epoch, convKey: st.convKey, wepoch: st.wepoch, mentionOnly: !!s.mentionOnly,
      banned: s.banned ?? [], mentionEveryoneAuthors: s.mentionEveryoneAuthors ?? [], mentionEveryoneAnyone: !!s.mentionEveryoneAnyone,
      roleMentions: s.roleMentions, roleMentionAuthors: s.roleMentionAuthors, sendDenied: s.sendDenied,
      postAuthors: s.postAuthors, reactDenied: s.reactDenied, reactors: s.reactors, commentDenied: s.commentDenied, commenters: s.commenters,
      timeouts: s.timeouts, nicknames: s.nicknames, joinedAtMs: s.joinedAtMs, image: s.communityImage, timerSecs: s.timerSecs,
    });
  }
  return out;
}

function fromConfig(config: NativeConcordConfig): Map<string, StreamView> {
  const set = (i: number | undefined) => (i === undefined ? undefined : config.sets[i]);
  const out = new Map<string, StreamView>();
  for (const ch of config.channels) {
    const c = config.communities[ch.community];
    for (const st of ch.streams) {
      out.set(st.pk, {
        community: c.id, communityName: c.name, channel: ch.id, channelName: ch.name,
        relays: c.relays, epoch: st.epoch, convKey: st.convKey, wepoch: st.wepoch, mentionOnly: !!ch.mentionOnly,
        banned: set(c.banned)!, mentionEveryoneAuthors: set(ch.mentionEveryoneAuthors)!, mentionEveryoneAnyone: !!c.mentionEveryoneAnyone,
        roleMentions: c.roleMentions, roleMentionAuthors: set(c.roleMentionAuthors), sendDenied: set(ch.sendDenied),
        postAuthors: set(st.postAuthors), reactDenied: set(ch.reactDenied), reactors: set(ch.reactors), commentDenied: set(ch.commentDenied), commenters: set(ch.commenters),
        timeouts: c.timeouts, nicknames: c.nicknames, joinedAtMs: c.joinedAtMs, image: c.image, timerSecs: c.timerSecs,
      });
    }
  }
  return out;
}

describe("encodeNativeConcordConfig", () => {
  it("resolves every stream exactly as the per-subscription list did", () => {
    const subs = concordSubsFixture().map((s, i) => ({ ...s, mentionOnly: i % 5 === 0 }));
    // mentionOnly is the channel's level, so both addresses of a channel carry the same.
    for (const s of subs) s.mentionOnly = s.channelId.charCodeAt(0) % 2 === 0;
    expect(fromConfig(encodeNativeConcordConfig(subs))).toEqual(fromSubs(subs));
  });

  it("writes each community and author list once", () => {
    const subs = concordSubsFixture();
    const config = encodeNativeConcordConfig(subs);
    expect(config.communities).toHaveLength(new Set(subs.map((s) => s.communityId)).size);
    expect(new Set(config.sets.map((s) => s.join(","))).size).toBe(config.sets.length);
    expect(JSON.stringify(config).length).toBeLessThan(JSON.stringify(subs).length / 5);
  });

  it("keeps a restricted channel's writer address as a second stream with its own posters", () => {
    const [read] = concordSubsFixture().filter((s) => s.postAuthors);
    const writer = { ...read, streams: [{ pk: "w".repeat(64), convKey: "k".repeat(64), epoch: "1", wepoch: "2" }], postAuthors: ["a".repeat(64)] };
    const config = encodeNativeConcordConfig([read, writer]);
    expect(config.channels).toHaveLength(1);
    const [readStream, writerStream] = config.channels[0].streams;
    expect(config.sets[readStream.postAuthors!]).toEqual(read.postAuthors);
    expect(writerStream).toMatchObject({ wepoch: "2" });
    expect(config.sets[writerStream.postAuthors!]).toEqual(["a".repeat(64)]);
  });

  it("lists every community's relays once", () => {
    const config = encodeNativeConcordConfig(concordSubsFixture());
    expect(nativeConcordRelays(config).length).toBe(new Set(config.communities.flatMap((c) => c.relays)).size);
  });
});
