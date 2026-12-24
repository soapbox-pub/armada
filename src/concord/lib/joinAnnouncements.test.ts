import { describe, expect, it } from "vitest";

import type { ChannelTimelineEntry, MemberJoinedTimelineEntry } from "@/components/chat/channelTimeline";
import { GATE_BITS } from "@/concord/lib/approvalGate";
import { foldControlState } from "@/concord/lib/control";
import type { CoalescedMember } from "@/concord/lib/guestbook";
import { announcementChannel, groupMemberJoins, joinAnnouncements } from "@/concord/lib/joinAnnouncements";
import { systemChannelChoice, withSystemChannel } from "@/concord/lib/systemChannel";
import { EVERYONE_DEFAULT } from "@/concord/lib/roles";
import { overwriteLocator, overwriteToJSON } from "@/concord/lib/roster";
import { hexKey, rankedCommunity } from "@/test/concordEditions";

const NOW = 1_700_000_000_000;

function setup() {
  const r = rankedCommunity(EVERYONE_DEFAULT);
  const channel = (eid: string, content: Record<string, unknown>) => r.c.edition({ vsk: "2", eid, author: r.c.owner, content: { private: false, ...content } });
  return { ...r, channel };
}

describe("announcementChannel", () => {
  it("picks a public chat channel named general, else the first public chat channel in order", () => {
    const r = setup();
    const [first, general, voice, secret] = [hexKey(), hexKey(), hexKey(), hexKey()];
    const editions = [
      ...r.base,
      r.channel(first, { name: "announcements", custom: { "armada.order": { position: 0 } } }),
      r.channel(voice, { name: "lounge", view: "voice", custom: { "armada.order": { position: 1 } } }),
      r.channel(general, { name: "General ", custom: { "armada.order": { position: 2 } } }),
    ];
    expect(announcementChannel(foldControlState(editions, r.c.id, r.c.owner))).toBe(general);

    const noGeneral = editions.filter((_, i) => i !== editions.length - 1);
    expect(announcementChannel(foldControlState(noGeneral, r.c.id, r.c.owner))).toBe(first);

    const onlyPrivate = [...r.base, r.channel(secret, { name: "general", private: true })];
    expect(announcementChannel(foldControlState(onlyPrivate, r.c.id, r.c.owner))).toBeUndefined();
  });

  it("picks the welcome channel while approval to post is on", () => {
    const r = setup();
    const [general, welcome] = [hexKey(), hexKey()];
    const verified = hexKey();
    const o = { scope: welcome, target: { kind: "everyone" as const }, allow: GATE_BITS, deny: 0n };
    const folded = foldControlState(
      [
        ...r.base,
        r.channel(general, { name: "general" }),
        r.channel(welcome, { name: "welcome" }),
        r.c.everyone(EVERYONE_DEFAULT & ~GATE_BITS, { prev: r.everyone }),
        r.c.role(verified, "m", GATE_BITS, { name: "Verified" }),
        r.c.edition({ vsk: "14", eid: overwriteLocator(r.c.id, o), author: r.c.owner, content: overwriteToJSON(o) }),
      ],
      r.c.id,
      r.c.owner,
    );
    expect(announcementChannel(folded)).toBe(welcome);
  });
});

describe("announcementChannel with a chosen channel", () => {
  it("follows the Community's choice, none included, while it is a public chat channel", () => {
    const r = setup();
    const [general, lobby, voice] = [hexKey(), hexKey(), hexKey()];
    const folded = foldControlState(
      [...r.base, r.channel(general, { name: "general" }), r.channel(lobby, { name: "lobby" }), r.channel(voice, { name: "hangout", view: "voice" })],
      r.c.id,
      r.c.owner,
    );
    const choose = (choice: string | null | undefined) => ({ ...folded, metadata: withSystemChannel({ name: "c", relays: [] }, choice) });
    expect(announcementChannel(choose(undefined))).toBe(general);
    expect(announcementChannel(choose(lobby))).toBe(lobby);
    expect(announcementChannel(choose(null))).toBeUndefined();
    // A pointer at a channel that can't take them falls back to the automatic choice.
    expect(announcementChannel(choose(voice))).toBe(general);
    expect(announcementChannel(choose(hexKey()))).toBe(general);
  });
});

describe("systemChannelChoice", () => {
  it("round-trips a channel, none and automatic, keeping other extensions", () => {
    const id = hexKey();
    const meta = { name: "c", relays: [], custom: { "x.other": 1 } };
    expect(systemChannelChoice(withSystemChannel(meta, id.toUpperCase()))).toBe(id);
    expect(systemChannelChoice(withSystemChannel(meta, null))).toBeNull();
    const cleared = withSystemChannel(withSystemChannel(meta, id), undefined);
    expect(systemChannelChoice(cleared)).toBeUndefined();
    expect(cleared.custom).toEqual({ "x.other": 1 });
    expect(systemChannelChoice({ name: "c", relays: [], custom: { "armada.system_channel": { channel: "nope" } } })).toBeUndefined();
  });
});

describe("joinAnnouncements", () => {
  it("announces each member once, at their standing Join, and skips the owner, the banned, departures and carried-over Joins", () => {
    const [ana, ben, cy, dee, eve, owner] = [hexKey(), hexKey(), hexKey(), hexKey(), hexKey(), hexKey()];
    const member = (pubkey: string, over: Partial<CoalescedMember> = {}): [string, CoalescedMember] =>
      [pubkey, { pubkey, state: "join", ms: NOW, rumorId: `r-${pubkey}`, fromSnapshot: false, ...over }];
    const coalesced = new Map([
      member(ana),
      member(ben, { state: "leave" }),
      member(cy, { fromSnapshot: true }),
      member(dee),
      member(eve, { ms: NOW + 1500 }),
      member(owner),
    ]);
    const entries = joinAnnouncements(coalesced, { banned: new Set([dee]), ownerHex: owner }, undefined);
    expect(entries).toEqual([
      { type: "member-joined", id: `member-joined:r-${ana}`, createdAt: NOW / 1000, members: [ana] },
      { type: "member-joined", id: `member-joined:r-${eve}`, createdAt: NOW / 1000 + 1, members: [eve] },
    ]);
  });
});

describe("joinAnnouncements floor", () => {
  it("skips members who joined before the viewer, keeping the viewer's own Join and later ones", () => {
    const [old, me, later] = [hexKey(), hexKey(), hexKey()];
    const member = (pubkey: string, ms: number): [string, CoalescedMember] =>
      [pubkey, { pubkey, state: "join", ms, rumorId: `r-${pubkey}`, fromSnapshot: false }];
    const coalesced = new Map([member(old, NOW - 60_000), member(me, NOW + 400), member(later, NOW + 5_000)]);
    // The vault's added_at lands in the same second as the viewer's own Join.
    const entries = joinAnnouncements(coalesced, { banned: new Set(), ownerHex: hexKey() }, NOW + 900);
    expect(entries.map((e) => e.members[0])).toEqual([me, later]);
  });

  it("dates a Join from ahead of the clock no later than now", () => {
    const ahead = hexKey();
    const coalesced = new Map([[ahead, { pubkey: ahead, state: "join" as const, ms: NOW + 30 * 60_000, rumorId: "r", fromSnapshot: false }]]);
    expect(joinAnnouncements(coalesced, { banned: new Set(), ownerHex: hexKey() }, undefined, NOW)[0].createdAt).toBe(NOW / 1000);
  });
});

describe("groupMemberJoins", () => {
  const join = (id: string, createdAt: number): MemberJoinedTimelineEntry => ({ type: "member-joined", id, createdAt, members: [id] });
  const chat = (id: string, createdAt: number) => ({ type: "banned-hidden", id, createdAt, count: 1, authors: 1 }) as ChannelTimelineEntry;
  const day = 24 * 60 * 60;
  const t0 = 1_700_000_000;

  it("folds adjacent joins on one day into one line, and keeps others apart", () => {
    const entries = [join("a", t0), join("b", t0 + 5), chat("x", t0 + 6), join("c", t0 + 7), join("d", t0 + day * 2)];
    const out = groupMemberJoins(entries);
    expect(out.map((e) => [e.id, e.type === "member-joined" ? e.members : null])).toEqual([
      ["a", ["a", "b"]],
      ["x", null],
      ["c", ["c"]],
      ["d", ["d"]],
    ]);
    expect(entries[0]).toEqual(join("a", t0));
  });

  it("returns the same array when nothing folds", () => {
    const entries = [join("a", t0), chat("x", t0 + 1), join("b", t0 + 2)];
    expect(groupMemberJoins(entries)).toBe(entries);
  });
});
