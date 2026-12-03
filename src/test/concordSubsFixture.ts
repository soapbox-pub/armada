import type { ConcordSub } from "@/concord/lib/concordNotifications";

/**
 * A deterministic set of Concord notification subscriptions shaped like a real
 * account's (34 communities, ~270 subscriptions, author lists up to ~580 keys,
 * restricted channels with their writer addresses), for benchmarking what the
 * native notification config costs. `NativeConfigBenchmarkTest.java` builds the
 * same shape for the Android side.
 */
export function concordSubsFixture(seed = 1): ConcordSub[] {
  let state = seed >>> 0 || 1;
  const rand = () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const hex = (n: number) => {
    let out = "";
    while (out.length < n) out += Math.floor(rand() * 0x1_0000_0000).toString(16).padStart(8, "0");
    return out.slice(0, n);
  };
  const keys = (n: number) => Array.from({ length: n }, () => hex(64)).sort();

  const subs: ConcordSub[] = [];
  for (let c = 0; c < COMMUNITIES.length; c++) {
    const shape = COMMUNITIES[c];
    const communityId = hex(64);
    const relays = Array.from({ length: shape.relays }, (_, i) => `wss://relay${c}-${i}.example`);
    const banned = keys(shape.banned);
    const members = keys(shape.members);
    const staff = members.slice(0, Math.min(4, members.length));
    const image = { url: `https://blossom.example/${hex(64)}`, key: hex(64), nonce: hex(24), hash: hex(64) };
    const roleMentions = [{ id: hex(32), name: "mods", anyone: false }];
    const nicknames = Object.fromEntries(members.slice(0, shape.nicknames).map((pk, i) => [pk, `nick${i}`]));
    // Restricted channels mostly share one poster list; the last differs, as one did in the measured account.
    const posterList = members.slice(0, Math.max(1, Math.floor(members.length * 0.8)));
    for (let ch = 0; ch < shape.channels; ch++) {
      const channelId = hex(64);
      const restricted = ch < shape.restricted;
      const posters = !restricted ? undefined : ch === shape.restricted - 1 && ch > 0 ? members.slice(0, Math.floor(members.length * 0.5)) : posterList;
      const sub: ConcordSub = {
        relays,
        communityId,
        communityName: `Community ${c}`,
        channelId,
        channelName: `channel-${ch}`,
        streams: [{ pk: hex(64), convKey: hex(64), epoch: String(1 + Math.floor(rand() * 4)) }],
        banned,
        mentionEveryoneAuthors: staff,
        ...(shape.roleMentions ? { roleMentions, roleMentionAuthors: staff.slice(0, 2) } : {}),
        ...(ch % 9 === 1 ? { sendDenied: keys(1 + Math.floor(rand() * 3)) } : {}),
        ...(posters ? { postAuthors: posters, reactors: posters } : {}),
        ...(shape.nicknames > 0 ? { nicknames } : {}),
        joinedAtMs: 1_700_000_000_000 + c,
        communityImage: image,
        timerSecs: 0,
        gitAttachments: [],
      } as ConcordSub;
      subs.push(sub);
      if (restricted) {
        // The writer address: a second subscription with its own posters.
        subs.push({ ...sub, streams: [{ pk: hex(64), convKey: hex(64), epoch: sub.streams[0].epoch, wepoch: "1" }], postAuthors: staff } as ConcordSub);
      }
    }
  }
  subs.sort((a, b) => (a.communityId !== b.communityId ? (a.communityId < b.communityId ? -1 : 1) : a.channelId < b.channelId ? -1 : 1));
  return subs;
}

interface CommunityShape {
  channels: number;
  restricted: number;
  members: number;
  banned: number;
  relays: number;
  nicknames: number;
  roleMentions: boolean;
}

/** Per community: what the measured account's held, rounded. */
const COMMUNITIES: CommunityShape[] = [
  { channels: 22, restricted: 6, members: 583, banned: 330, relays: 5, nicknames: 2, roleMentions: true },
  { channels: 18, restricted: 4, members: 310, banned: 20, relays: 5, nicknames: 1, roleMentions: true },
  { channels: 16, restricted: 3, members: 220, banned: 12, relays: 4, nicknames: 0, roleMentions: false },
  { channels: 14, restricted: 2, members: 180, banned: 8, relays: 4, nicknames: 1, roleMentions: true },
  { channels: 12, restricted: 2, members: 120, banned: 6, relays: 4, nicknames: 0, roleMentions: false },
  { channels: 12, restricted: 1, members: 90, banned: 4, relays: 4, nicknames: 0, roleMentions: false },
  ...Array.from({ length: 28 }, (_, i): CommunityShape => ({
    channels: 3 + (i % 7),
    restricted: i % 5 === 0 ? 1 : 0,
    members: 20 + (i * 13) % 60,
    banned: i % 4,
    relays: 3 + (i % 3),
    nicknames: i % 6 === 0 ? 1 : 0,
    roleMentions: i % 3 === 0,
  })),
];
