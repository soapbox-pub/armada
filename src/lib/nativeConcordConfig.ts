import type { ConcordSub } from "@/concord/lib/concordNotifications";
import type { HeldRoleMention } from "@/concord/lib/roleMentions";

/**
 * The Concord plane of the Android notification config, in the shape the service
 * consumes (`ConcordConfig.java`). A {@link ConcordSub} per subscription repeats its
 * community's lists in every channel, which made the config megabytes for a member
 * of a few large communities: each configure crossed the bridge, was rewritten to
 * SharedPreferences and reparsed whole. Here a community's fields are written once,
 * every author list once (by index into `sets`), and a channel's read and writer
 * addresses are one channel with two streams, each with its own posters.
 */
export interface NativeConcordConfig {
  v: 3;
  /** Author lists (sorted hex), referenced by index from the records below. */
  sets: string[][];
  communities: NativeConcordCommunity[];
  channels: NativeConcordChannel[];
}

export interface NativeConcordCommunity {
  id: string;
  name: string;
  relays: string[];
  image?: { url: string; key: string; nonce: string; hash: string };
  timerSecs: number;
  banned: number;
  mentionEveryoneAnyone?: true;
  roleMentions?: HeldRoleMention[];
  roleMentionAuthors?: number;
  clockOffsetMs?: number;
  timeouts?: { pk: string; fromSecs: number; until: number }[];
  nicknames?: Record<string, string>;
  /** The encrypted pictures riding them (CORD-04 §10), as the icon's pointer. */
  pictures?: Record<string, { url: string; key: string; nonce: string; hash: string }>;
  joinedAtMs?: number;
}

export interface NativeConcordChannel {
  /** Index into `communities`. */
  community: number;
  id: string;
  name: string;
  mentionOnly?: true;
  mentionEveryoneAuthors: number;
  sendDenied?: number;
  reactDenied?: number;
  reactors?: number;
  commentDenied?: number;
  commenters?: number;
  streams: NativeConcordStream[];
}

export interface NativeConcordStream {
  pk: string;
  convKey: string;
  epoch: string;
  wepoch?: string;
  postAuthors?: number;
}

/** Subscriptions already filtered and level-resolved, with `mentionOnly` where set. */
export type ResolvedConcordSub = ConcordSub & { mentionOnly?: boolean };

/**
 * Encode the per-subscription list. Community fields are taken from a community's
 * first subscription: `buildConcordSubs` derives them from the community alone.
 */
export function encodeNativeConcordConfig(subs: readonly ResolvedConcordSub[]): NativeConcordConfig {
  const sets: string[][] = [];
  // By identity first (the builder shares one array across a community's channels),
  // then by content, so the encoding costs a join per distinct list, not per use.
  const byRef = new Map<readonly string[], number>();
  const byContent = new Map<string, number>();
  const intern = (list: readonly string[]): number => {
    let index = byRef.get(list);
    if (index !== undefined) return index;
    const key = list.join(",");
    index = byContent.get(key);
    if (index === undefined) {
      index = sets.length;
      sets.push([...list]);
      byContent.set(key, index);
    }
    byRef.set(list, index);
    return index;
  };

  const communities: NativeConcordCommunity[] = [];
  const communityIndex = new Map<string, number>();
  const channels: NativeConcordChannel[] = [];
  const channelIndex = new Map<string, NativeConcordChannel>();

  for (const sub of subs) {
    let community = communityIndex.get(sub.communityId);
    if (community === undefined) {
      community = communities.length;
      communityIndex.set(sub.communityId, community);
      communities.push({
        id: sub.communityId,
        name: sub.communityName,
        relays: sub.relays,
        ...(sub.communityImage && { image: sub.communityImage }),
        timerSecs: sub.timerSecs,
        banned: intern(sub.banned ?? []),
        ...(sub.mentionEveryoneAnyone && { mentionEveryoneAnyone: true as const }),
        ...(sub.roleMentions && { roleMentions: sub.roleMentions }),
        ...(sub.roleMentionAuthors && { roleMentionAuthors: intern(sub.roleMentionAuthors) }),
        ...(sub.clockOffsetMs ? { clockOffsetMs: sub.clockOffsetMs } : {}),
        ...(sub.timeouts && { timeouts: sub.timeouts }),
        ...(sub.nicknames && { nicknames: sub.nicknames }),
        ...(sub.pictures && { pictures: sub.pictures }),
        ...(sub.joinedAtMs !== undefined && { joinedAtMs: sub.joinedAtMs }),
      });
    }
    const streams = sub.streams.map((s): NativeConcordStream => ({
      pk: s.pk,
      convKey: s.convKey,
      epoch: s.epoch,
      ...(s.wepoch !== undefined && { wepoch: s.wepoch }),
      ...(sub.postAuthors && { postAuthors: intern(sub.postAuthors) }),
    }));
    const key = `${sub.communityId}\u0000${sub.channelId}`;
    const existing = channelIndex.get(key);
    if (existing) {
      // A restricted channel's writer address: the same channel, one more stream.
      existing.streams.push(...streams);
      continue;
    }
    const channel: NativeConcordChannel = {
      community,
      id: sub.channelId,
      name: sub.channelName,
      ...(sub.mentionOnly && { mentionOnly: true as const }),
      mentionEveryoneAuthors: intern(sub.mentionEveryoneAuthors ?? []),
      ...(sub.sendDenied && { sendDenied: intern(sub.sendDenied) }),
      ...(sub.reactDenied && { reactDenied: intern(sub.reactDenied) }),
      ...(sub.reactors && { reactors: intern(sub.reactors) }),
      ...(sub.commentDenied && { commentDenied: intern(sub.commentDenied) }),
      ...(sub.commenters && { commenters: intern(sub.commenters) }),
      streams,
    };
    channelIndex.set(key, channel);
    channels.push(channel);
  }
  return { v: 3, sets, communities, channels };
}

/** The relays a config watches, for validating the service's AUTH challenges. */
export function nativeConcordRelays(config: NativeConcordConfig): string[] {
  return [...new Set(config.communities.flatMap((c) => c.relays))];
}
