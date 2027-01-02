// Browser-side seed harness for a populated Concord community, used by
// `scripts/perf-profile.mjs` (bulk, `__armadaSeedConcord`) and by
// `e2e/landing-screenshots.spec.ts` (a scripted conversation with roles,
// categories, replies, reactions and threads, `__armadaSeedConcordScript`).
//
// Mints a real community (CORD-01 ids and keys), writes its genesis control
// editions — sealed and wrapped exactly as `publishEdition` does, then opened
// and stored through the production `writeOpened` — and fills its channels
// with chat rumors through `writeRumors`, the writer the decode path feeds. The
// viewer's membership goes where `useCommunityList` reads it: the folded cache
// AND a real kind-33302 fragment in `main`, since without the fragment the
// list query can settle empty before the folded cache is read.
//
// Nothing here touches a relay. The community names an unroutable relay, and
// the harness answers whatever the app sends it.
import { bytesToHex } from "@noble/hashes/utils";
import { finalizeEvent, nip44 } from "nostr-tools";

import { buildConcordCommentTags } from "@/concord/lib/chat";
import { withChannelCategory } from "@/concord/lib/channelCategory";
import { withChannelView } from "@/concord/lib/channelView";
import { mintCommunity } from "@/concord/lib/community";
import { accessPlane } from "@/concord/lib/delivery";
import { buildBundleEvent, buildInviteUrl, type InviteBundle } from "@/concord/lib/invite";
import { toJoinMaterial, communityListFoldKey, type CommunityList } from "@/concord/lib/communityList";
import {
  buildChannelEdition,
  buildEmojiSetEdition,
  buildGrantEdition,
  buildMetadataEdition,
  buildRoleEdition,
  currentControlWriteGroup,
  sealEdition,
} from "@/concord/lib/control";
import { emojiTags, encodeEmojiList, type EmojiEntry } from "@/concord/lib/emojiSet";
import { buildJoinRumor, buildTimeoutRumor, currentGuestbookGroup, sealGuestbook } from "@/concord/lib/guestbook";
import { encryptImageBlob } from "@/concord/lib/image";
import { openPlaneWraps } from "@/concord/lib/planeSync";
import { KIND_COMMENT, KIND_COMMUNITY_LIST_FRAG, KIND_REACTION } from "@/concord/lib/kinds";
import { fragment, serializeFragList } from "@/concord/lib/listFrag";
import { EVERYONE_DEFAULT, hexToColor, Permissions } from "@/concord/lib/roles";
import { writeOpened, writeRumors } from "@/concord/lib/rumorStore";
import { buildRumor, channelBindingTags, openWrap, sealRumor, wrapSeal } from "@/concord/lib/stream";
import { channelGroupKey, editionBinding, everyoneLocator, grantLocator } from "@/concord/lib/derive";
import { buildEditionRumor, parseEdition } from "@/concord/lib/edition";
import { everyoneToJSON, VSK_RANKED_ROLE } from "@/concord/lib/roster";
import { KIND_SEAL_ENCRYPTED } from "@/concord/lib/kinds";
import { queryChannelRumors, readStreamCursor } from "@/concord/lib/rumorStore";
import { readFolded, writeFolded } from "@/lib/foldedCache";
import { appEventStore } from "@/lib/db/mainEventStore";
import { getArmadaDB } from "@/lib/db/armadaDB";
import { normalizeRelayUrl } from "@/lib/platform";

import type { OpenedChat } from "@/concord/lib/chat";
import type { NostrEvent } from "nostr-tools";
import type { Community, ImagePointer } from "@/concord/lib/types";
import type { NostrRumor } from "@/lib/nostrRumor";

export interface ConcordSeedPayload {
  /** The viewer's secret key, hex. They own the community. */
  sk: string;
  /** Other members' pubkeys, hex — the authors that aren't the viewer. */
  others: string[];
  /** Messages per channel; the first channel is the big one. */
  channelSizes: number[];
  /** Line pool; varied so the flood heuristic sees conversation, not spam. */
  lines: string[];
  /**
   * Seed the community as a fresh device holds it: every message becomes a real
   * wrap (returned, for the harness relay to serve), and only each channel's
   * newest `localNewest` are stored. Every message is the viewer's, since only
   * the viewer can sign a seal here.
   */
  relayHistory?: { localNewest: number };
  /** Switch the community to the vsk-13 Roster (CORD-04 §2), so the owner's background duties keep running. */
  ranked?: boolean;
  /** Another key owns the community instead (hex secret key); the viewer is a member. */
  ownerSk?: string;
  /** The owner times the viewer out until this many seconds from now (CORD-04 §8). Needs `ownerSk`. */
  timeoutViewerSecs?: number;
  /** Add a voice Channel by this name after the chat ones. */
  voiceChannel?: string;
  /** Add the community to the membership already seeded rather than replace it (a profile seeded in steps). */
  appendMembership?: boolean;
}

export interface ConcordSeedResult {
  communityId: string;
  channelIds: string[];
  /** With `relayHistory`: every chat wrap, for the harness relay. */
  wraps?: NostrEvent[];
}

export interface ManySeedPayload {
  /** The viewer's secret key, hex. A member, not the owner, of every community. */
  sk: string;
  communities: number;
  /** Guestbook Joins per community besides the viewer's, each from its own key. */
  members: number;
  /** Chat messages per community, in #general, on disk. */
  messages: number;
  /**
   * Newer #general messages per community that exist only as wraps on the relay, sent
   * while the device was away for `awaySecs`; the wire's cursor is left from before them.
   */
  missed?: number;
  awaySecs?: number;
  /**
   * Fewer, sent while the app is closed after a first boot: returned apart, and dated
   * from `laterInMs` after seeding ends, so the harness boots that first and waits for them.
   */
  later?: number;
  laterInMs?: number;
  lines: string[];
}

export interface ManySeedResult {
  communities: Array<{ communityId: string; channelIds: string[]; chatPks: string[] }>;
  /** Every Control and Guestbook wrap, and the missed chat, for the harness relay to serve back. */
  wraps: NostrEvent[];
  /** The `later` chat wraps. */
  laterWraps: NostrEvent[];
  /** When the newest of them is dated (unix ms): not before then may they be "sent". */
  laterAtMs: number;
}

/** `scripts/release-gate.mjs`'s world, built at HEAD and served by its relays to any build. */
export interface GateWorldPayload {
  /** The owner: the page is logged in as them afterwards, to turn the approval gate on. */
  ownerSk: string;
  /** The member the gate measures, joining on a fresh install. */
  memberSk: string;
  /** Members besides the measured one, each with a Join and a post in #general. */
  members: number;
  channels: number;
  relays: string[];
  /** Origin the invite link is built on. */
  base: string;
  lines: string[];
}

export interface GateWorldResult {
  communityId: string;
  channelIds: string[];
  /** Control, Guestbook and chat wraps, plus the invite bundle. */
  events: NostrEvent[];
  invitePath: string;
  /** Each channel's access plane, for the harness to flood. */
  planes: Array<{ pk: string; sk: string }>;
}

declare global {
  interface Window {
    __armadaGateWorld?: (payload: GateWorldPayload) => Promise<GateWorldResult>;
    __armadaSeedConcordMany?: (payload: ManySeedPayload) => Promise<ManySeedResult>;
    __armadaSeedConcord?: (payload: ConcordSeedPayload) => Promise<ConcordSeedResult>;
    __armadaSeedConcordScript?: (payload: ScriptedSeedPayload) => Promise<ScriptedSeedResult>;
    __armadaConcordCoverage?: typeof concordCoverage;
  }
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function random32(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

async function seed(p: ConcordSeedPayload): Promise<ConcordSeedResult> {
  const sk = hexToBytes(p.sk);
  const signer = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, sk) };
  const self = finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, sk).pubkey;
  localStorage.setItem(`armada:relay-prompt-shown:${self}`, "1");
  const ownerSk = p.ownerSk ? hexToBytes(p.ownerSk) : sk;
  const ownerSigner = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, ownerSk) };
  const owner = finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, ownerSk).pubkey;

  const { community, generalChannelId } = mintCommunity("Perf Harbor", owner, ["wss://relay.invalid"]);
  const control = currentControlWriteGroup(community);
  const channelIds = [generalChannelId, ...p.channelSizes.slice(1).map(() => random32())];
  const voiceId = p.voiceChannel ? random32() : undefined;

  // Genesis: the metadata edition, then one edition per channel.
  const genesis = [
    buildMetadataEdition(community.id, { name: community.name, relays: community.relays }, { actorPubkey: owner, version: 1n }),
    ...channelIds.map((id, i) =>
      buildChannelEdition(id, { name: i === 0 ? "general" : `channel-${i}`, private: false }, { actorPubkey: owner, version: 1n }),
    ),
    ...(voiceId && p.voiceChannel
      ? [buildChannelEdition(voiceId, withChannelView({ name: p.voiceChannel, private: false }, "voice"), { actorPubkey: owner, version: 1n })]
      : []),
  ];
  if (p.ranked) {
    const legacy = channelIds.map((id) => bytesToHex(id)).sort();
    genesis.push(
      buildEditionRumor({
        vsk: VSK_RANKED_ROLE,
        entityId: everyoneLocator(community.id),
        version: 1n,
        content: everyoneToJSON(EVERYONE_DEFAULT, legacy),
        actorPubkey: owner,
        binding: editionBinding(community.id),
      }),
    );
  }
  const opened = await Promise.all(genesis.map(async (r) => openWrap(await sealEdition(r, control, ownerSigner), control)));
  await writeOpened(community.idHex, opened, "control", { refounded: false });
  if (p.timeoutViewerSecs !== undefined) {
    const group = currentGuestbookGroup(community);
    const ms = Date.now() - 1_000;
    const rumor = buildTimeoutRumor(owner, self, Math.floor(ms / 1000) + p.timeoutViewerSecs, ms);
    await writeOpened(community.idHex, openPlaneWraps([await sealGuestbook(rumor, group, ownerSigner)], [group]), "guestbook");
  }

  // Chat: spread over ~90 days, mostly the viewer (exempt from flood folding).
  const nowMs = Date.now() - 60_000;
  const span = 90 * 24 * 3600 * 1000;
  const wraps: NostrEvent[] = [];
  for (const [ci, size] of p.channelSizes.entries()) {
    const channelIdHex = bytesToHex(channelIds[ci]);
    const batch: OpenedChat[] = [];
    for (let i = 0; i < size; i++) {
      const author = p.relayHistory || i % 3 === 0 || p.others.length === 0 ? self : p.others[i % p.others.length];
      const ms = Math.floor(nowMs - span + (span * i) / size);
      const content = `${p.lines[(i + ci) % p.lines.length]} (#${i})`;
      const rumor = buildRumor({ kind: 9, content, tags: channelBindingTags(channelIdHex, 0n), pubkey: author, ms });
      batch.push({
        rumorId: rumor.id,
        author,
        kind: 9,
        content,
        tags: rumor.tags,
        ms,
        createdAt: rumor.created_at,
        channelIdHex,
        epoch: 0n,
      });
      if (p.relayHistory) {
        // The production wrap, re-signed at the message's own time (CORD-01: never backdated).
        const group = channelGroupKey(community.root, channelIds[ci], 0);
        const w = await wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, group, signer), group);
        wraps.push(finalizeEvent({ kind: w.kind, content: w.content, tags: w.tags, created_at: rumor.created_at }, group.sk));
      }
    }
    const local = p.relayHistory ? batch.slice(-p.relayHistory.localNewest) : batch;
    for (let i = 0; i < local.length; i += 500) await writeRumors(community.idHex, local.slice(i, i + 500));
  }

  await writeMembership(community, sk, self, p.appendMembership);
  return {
    communityId: community.idHex,
    channelIds: [...channelIds, ...(voiceId ? [voiceId] : [])].map(bytesToHex),
    ...(p.relayHistory ? { wraps } : {}),
  };
}

/**
 * A ranked community the owner holds on this device, its genesis, Guestbook and a post
 * from every member also returned as relay events, and an invite link to it. The
 * harness then turns approval on through the owner's real UI, so the writer epochs and
 * their deliveries are minted by the production duties, not built here.
 */
async function gateWorld(p: GateWorldPayload): Promise<GateWorldResult> {
  const ownerSk = hexToBytes(p.ownerSk);
  const signerOf = (k: Uint8Array) => ({ signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, k) });
  const pkOf = (k: Uint8Array) => finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, k).pubkey;
  const owner = pkOf(ownerSk);
  localStorage.setItem(`armada:relay-prompt-shown:${owner}`, "1");
  const nowMs = Date.now() - 60_000;
  const span = 30 * 24 * 3600 * 1000;

  const { community, generalChannelId } = mintCommunity("Gate Harbor", owner, p.relays);
  const control = currentControlWriteGroup(community);
  const channelIds = [generalChannelId, ...Array.from({ length: p.channels - 1 }, () => random32())];
  const genesis = [
    buildMetadataEdition(community.id, { name: community.name, relays: community.relays }, { actorPubkey: owner, version: 1n }),
    ...channelIds.map((id, i) => buildChannelEdition(id, { name: i === 0 ? "general" : `channel-${i}`, private: false }, { actorPubkey: owner, version: 1n })),
    buildEditionRumor({
      vsk: VSK_RANKED_ROLE,
      entityId: everyoneLocator(community.id),
      version: 1n,
      content: everyoneToJSON(EVERYONE_DEFAULT, channelIds.map((id) => bytesToHex(id)).sort()),
      actorPubkey: owner,
      binding: editionBinding(community.id),
    }),
  ];
  const events: NostrEvent[] = [];
  const controlWraps = await Promise.all(genesis.map((r) => sealEdition(r, control, signerOf(ownerSk))));
  await writeOpened(community.idHex, controlWraps.map((w) => openWrap(w, control)), "control", { refounded: false });
  events.push(...controlWraps);

  // Joins: the owner, the measured member, then the rest, each re-signed at its own time.
  const group = currentGuestbookGroup(community);
  const memberKeys = [hexToBytes(p.memberSk), ...Array.from({ length: p.members }, () => random32())];
  const joins: NostrEvent[] = [];
  for (const [i, k] of [ownerSk, ...memberKeys].entries()) {
    const join = buildJoinRumor(pkOf(k), Math.floor(nowMs - span + (span * i) / (memberKeys.length + 1)));
    const w = await sealGuestbook(join, group, signerOf(k));
    joins.push(finalizeEvent({ kind: w.kind, content: w.content, tags: w.tags, created_at: join.created_at }, group.sk));
  }
  for (let i = 0; i < joins.length; i += 500) await writeOpened(community.idHex, openPlaneWraps(joins.slice(i, i + 500), [group]), "guestbook");
  events.push(...joins);

  // A recent post from every member in #general, so the gate's "who keeps posting" has seen them.
  const channelIdHex = bytesToHex(generalChannelId);
  const chat = channelGroupKey(community.root, generalChannelId, 0);
  const posts: OpenedChat[] = [];
  for (const [i, k] of memberKeys.entries()) {
    const author = pkOf(k);
    const ms = nowMs - 3600_000 + i * 1000;
    const content = `${p.lines[i % p.lines.length]} (#gate-${i})`;
    const rumor = buildRumor({ kind: 9, content, tags: channelBindingTags(channelIdHex, 0n), pubkey: author, ms });
    posts.push({ rumorId: rumor.id, author, kind: 9, content, tags: rumor.tags, ms, createdAt: rumor.created_at, channelIdHex, epoch: 0n });
    const w = await wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, chat, signerOf(k)), chat);
    events.push(finalizeEvent({ kind: w.kind, content: w.content, tags: w.tags, created_at: rumor.created_at }, chat.sk));
  }
  for (let i = 0; i < posts.length; i += 500) await writeRumors(community.idHex, posts.slice(i, i + 500));
  await writeMembership(community, ownerSk, owner);

  // The invite, as `useInvites` mints a link: no private Channels, the community's relays.
  const bundle: InviteBundle = {
    community_id: community.idHex,
    owner: community.owner,
    owner_salt: bytesToHex(community.ownerSalt),
    community_root: bytesToHex(community.root),
    root_epoch: Number(community.rootEpoch),
    ...(community.controlPk ? { control_pk: community.controlPk } : {}),
    channels: [],
    relays: community.relays,
    name: community.name,
  };
  const token = crypto.getRandomValues(new Uint8Array(16));
  const linkSk = random32();
  events.push(await buildBundleEvent(bundle, token, linkSk));
  const invite = new URL(buildInviteUrl(p.base, pkOf(linkSk), token, community.relays));

  return {
    communityId: community.idHex,
    channelIds: channelIds.map(bytesToHex),
    events,
    invitePath: invite.pathname + invite.hash,
    planes: channelIds.map((id) => {
      const plane = accessPlane(community, id);
      return { pk: plane.pk, sk: bytesToHex(plane.sk) };
    }),
  };
}

/**
 * Many communities as a long-time member holds them: each owned by another key, a
 * Guestbook of `members` Joins, and a stretch of #general. The Control and
 * Guestbook wraps are returned so the harness relay answers sweeps with them.
 */
async function seedMany(p: ManySeedPayload): Promise<ManySeedResult> {
  const sk = hexToBytes(p.sk);
  const self = finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, sk).pubkey;
  const selfSigner = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, sk) };
  localStorage.setItem(`armada:relay-prompt-shown:${self}`, "1");
  const minted: Community[] = [];
  const results: ManySeedResult["communities"] = [];
  const wraps: NostrEvent[] = [];
  const laterWraps: NostrEvent[] = [];
  const laterMakers: Array<(baseMs: number) => Promise<void>> = [];
  const nowMs = Date.now() - 60_000;
  const awayMs = (p.awaySecs ?? 7200) * 1000;
  const span = 60 * 24 * 3600 * 1000;
  // Local history ends where the device went away.
  const localEndMs = nowMs - awayMs;

  for (let c = 0; c < p.communities; c++) {
    const ownerSk = random32();
    const ownerSigner = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, ownerSk) };
    const owner = finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, ownerSk).pubkey;
    const { community, generalChannelId } = mintCommunity(`Harbor ${c}`, owner, ["wss://relay.invalid"]);
    const control = currentControlWriteGroup(community);
    const channelIds = [generalChannelId, random32(), random32()];
    const genesis = [
      buildMetadataEdition(community.id, { name: community.name, relays: community.relays }, { actorPubkey: owner, version: 1n }),
      ...channelIds.map((id, i) =>
        buildChannelEdition(id, { name: i === 0 ? "general" : `channel-${i}`, private: false }, { actorPubkey: owner, version: 1n }),
      ),
    ];
    const controlWraps = await Promise.all(genesis.map((r) => sealEdition(r, control, ownerSigner)));
    await writeOpened(community.idHex, controlWraps.map((w) => openWrap(w, control)), "control", { refounded: false });
    wraps.push(...controlWraps);

    const group = currentGuestbookGroup(community);
    const authors: string[] = [];
    const memberSks: Uint8Array[] = [];
    const joins: NostrEvent[] = [await sealGuestbook(buildJoinRumor(self, nowMs - span), group, selfSigner)];
    for (let i = 0; i < p.members; i++) {
      const mk = random32();
      const pk = finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, mk).pubkey;
      authors.push(pk);
      memberSks.push(mk);
      const signer = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, mk) };
      const join = buildJoinRumor(pk, Math.floor(nowMs - span + (span * i) / p.members));
      const w = await sealGuestbook(join, group, signer);
      // Re-signed at the Join's own time, as `seed` does for chat: it arrived then, not now.
      joins.push(finalizeEvent({ kind: w.kind, content: w.content, tags: w.tags, created_at: join.created_at }, group.sk));
    }
    for (let i = 0; i < joins.length; i += 500) {
      await writeOpened(community.idHex, openPlaneWraps(joins.slice(i, i + 500), [group]), "guestbook");
    }
    wraps.push(...joins);

    const channelIdHex = bytesToHex(generalChannelId);
    const batch: OpenedChat[] = [];
    for (let i = 0; i < p.messages; i++) {
      const author = authors[i % Math.max(1, authors.length)] ?? self;
      const ms = Math.floor(localEndMs - span + (span * i) / p.messages);
      const content = `${p.lines[(i + c) % p.lines.length]} (#c${c}-${i})`;
      const rumor = buildRumor({ kind: 9, content, tags: channelBindingTags(channelIdHex, 0n), pubkey: author, ms });
      batch.push({ rumorId: rumor.id, author, kind: 9, content, tags: rumor.tags, ms, createdAt: rumor.created_at, channelIdHex, epoch: 0n });
    }
    for (let i = 0; i < batch.length; i += 500) await writeRumors(community.idHex, batch.slice(i, i + 500));

    const chat = channelGroupKey(community.root, generalChannelId, 0);
    const chatWrap = async (i: number, ms: number, label: string) => {
      const k = i % Math.max(1, memberSks.length);
      const mk = memberSks[k] ?? sk;
      const author = authors[k] ?? self;
      const content = `${p.lines[(i + c) % p.lines.length]} (#c${c}-${label}-${i})`;
      const rumor = buildRumor({ kind: 9, content, tags: channelBindingTags(channelIdHex, 0n), pubkey: author, ms });
      const signer = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, mk) };
      const w = await wrapSeal(await sealRumor(rumor, KIND_SEAL_ENCRYPTED, chat, signer), chat);
      // Re-signed at the message's own time, as `seed` does: a wrap is never backdated.
      return finalizeEvent({ kind: w.kind, content: w.content, tags: w.tags, created_at: rumor.created_at }, chat.sk);
    };
    for (let i = 0; i < (p.missed ?? 0); i++) {
      wraps.push(await chatWrap(i, Math.floor(localEndMs + 60_000 + ((awayMs - 120_000) * i) / Math.max(1, (p.missed ?? 1) - 1)), "missed"));
    }
    laterMakers.push(async (baseMs) => {
      for (let i = 0; i < (p.later ?? 0); i++) laterWraps.push(await chatWrap(i, baseMs + i * 1_000, "later"));
    });

    minted.push(community);
    results.push({
      communityId: community.idHex,
      channelIds: channelIds.map(bytesToHex),
      chatPks: channelIds.map((id) => channelGroupKey(community.root, id, 0).pk),
    });
  }

  await writeMembership(minted, sk, self);
  // Dated after everything above, as a message sent once the first boot is over would be.
  const laterBase = Date.now() + (p.laterInMs ?? 45_000);
  for (const make of laterMakers) await make(laterBase);
  if (p.missed) {
    // The wire last read the relay just before the device went away.
    const relay = normalizeRelayUrl("wss://relay.invalid") ?? "wss://relay.invalid";
    await getArmadaDB().kv.set(`wire-cursor:${self}:${relay}`, Math.floor(localEndMs / 1000));
  }
  return { communities: results, wraps, laterWraps, laterAtMs: laterBase + Math.max(0, (p.later ?? 0) - 1) * 1_000 };
}

/** Per channel: rumors on this device, and whether its history walk reached the bottom. */
async function concordCoverage(communityId: string, channelIds: string[]) {
  return Promise.all(channelIds.map(async (id) => ({
    stored: (await queryChannelRumors(communityId, id, { limit: 100_000 })).length,
    exhausted: Boolean((await readStreamCursor(id))?.exhausted),
  })));
}

/**
 * Membership: the folded cache the list boots from, and a real fragment.
 * `communities` in rail order.
 */
async function writeMembership(community: Community | Community[], sk: Uint8Array, self: string, append = false): Promise<void> {
  const communities = Array.isArray(community) ? community : [community];
  const held = append ? (await readFolded<{ list: CommunityList }>(communityListFoldKey(self)))?.list.entries ?? [] : [];
  const ids = new Set(communities.map((c) => c.idHex));
  const list: CommunityList = {
    entries: [
      ...held.filter((e) => !ids.has(e.community_id)),
      ...communities.map((c, i) => {
        const jm = toJoinMaterial(c, { relays: c.relays });
        return { community_id: c.idHex, seed: jm, current: jm, added_at: Date.now() - (communities.length - i) * 1000 };
      }),
    ],
    tombstones: [],
  };
  await writeFolded(communityListFoldKey(self), { event: null, list });
  const [frag] = fragment(list);
  const content = nip44.v2.encrypt(serializeFragList(frag), nip44.v2.utils.getConversationKey(sk, self));
  const event = finalizeEvent(
    { kind: KIND_COMMUNITY_LIST_FRAG, tags: [["d", "0"]], content, created_at: Math.floor(Date.now() / 1000) },
    sk,
  );
  await (await appEventStore()).event(event);
}

// ── Scripted communities (landing screenshots) ──────────────────────────────

/** One rumor in a scripted channel. */
export interface ScriptedMessage {
  /** A local handle other messages can point at (replies, reactions, threads). */
  key?: string;
  /** Index into the community's `channels`. */
  channel: number;
  /** Author pubkey, hex. */
  author: string;
  /** 9 (message, the default), 7 (reaction), 5 (a deletion of `target`) or 1111 (thread reply). */
  kind?: number;
  content: string;
  /** Seconds before now. */
  agoSec: number;
  /** Inline (NIP-C7 `q`) reply to the message with this key. */
  quote?: string;
  /** A reaction's target, or a thread reply's parent, by key. */
  target?: string;
  tags?: string[][];
  /** Shortcodes from the community's `emoji` this rumor shows, tagged with their keys (CORD-04 §11). */
  emoji?: string[];
}

export interface ScriptedCommunity {
  name: string;
  description?: string;
  /** Icon image as SVG markup, encrypted into a real pointer (see `seedIcon`). */
  iconSvg?: string;
  /** Banner image as SVG markup, seeded like `iconSvg`. */
  bannerSvg?: string;
  channels: Array<{ name: string; category?: string; forum?: boolean }>;
  /** Server-scope roles, highest authority first; `members` are pubkeys (hex). */
  roles?: Array<{ name: string; color: string; members: string[]; hoist?: boolean }>;
  /**
   * Another key's secret, hex, that signs the community's details in the
   * owner's stead under an Admin Role the owner grants it, as the Discord bridge
   * portal's imports from before it asked owners to sign them were made: the
   * owner then never signed them, and invites can't be verified (CORD-05 §1).
   */
  metadataBy?: string;
  /** The community's Emoji Set (CORD-04 §11), each drawn from SVG into a 128px PNG (see `seedEmojiSet`). */
  emoji?: Array<{ shortcode: string; svg: string }>;
  messages: ScriptedMessage[];
}

export interface ScriptedSeedPayload {
  /** The viewer's secret key, hex. They own every community. */
  sk: string;
  /** Rail order; the first is the one the screenshots open. */
  communities: ScriptedCommunity[];
}

export interface ScriptedSeedResult {
  communities: Array<{
    communityId: string;
    channelIds: string[];
    /** The details' head, for a stub that offers the owner a copy to sign (`ep` and content of the next). */
    metadataHead: { version: string; hash: string; content: string };
    /** Rumor ids by message `key`. */
    ids: Record<string, string>;
  }>;
}

/**
 * An icon behind a real, encrypted CORD-02 pointer, with its plaintext already
 * in the content-addressed cache `decryptImageBytes` reads before it fetches
 * anything, so the app renders it through the production path and the
 * pointer's unroutable URL is never dialed.
 */
async function seedIcon(svg: string): Promise<ImagePointer> {
  const blob = new Blob([svg], { type: "image/svg+xml" });
  const { key, nonce, hash } = await encryptImageBlob(blob);
  const cache = await caches.open("concord-images");
  await cache.put(`/${hash}`, new Response(blob, { headers: { "Content-Type": "image/svg+xml" } }));
  return { url: `https://blossom.invalid/${hash}`, key, nonce, hash };
}

/** SVG markup drawn into a 128px PNG, the shape an Emoji Set image takes. */
async function svgToPng(svg: string): Promise<Blob> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  canvas.getContext("2d")!.drawImage(img, 0, 0, 128, 128);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob"))), "image/png"));
}

/**
 * An Emoji Set behind real encrypted pointers, the list's and each image's, with
 * every plaintext already in the cache `decryptImageBytes` reads first (as
 * `seedIcon`), so the app opens them through the production path.
 */
async function seedEmojiSet(emoji: Array<{ shortcode: string; svg: string }>): Promise<{ content: string; entries: EmojiEntry[] }> {
  const cache = await caches.open("concord-images");
  const entries: EmojiEntry[] = [];
  for (const e of emoji) {
    const png = await svgToPng(e.svg);
    const { key, nonce, hash } = await encryptImageBlob(png);
    await cache.put(`/${hash}`, new Response(png, { headers: { "Content-Type": "image/png" } }));
    entries.push({ shortcode: e.shortcode, image: { url: `https://blossom.invalid/${hash}`, key, nonce, hash }, m: "image/png", raw: {} });
  }
  const list = new Blob([encodeEmojiList({ entries, raw: {} })], { type: "application/octet-stream" });
  const { key, nonce, hash } = await encryptImageBlob(list);
  await cache.put(`/${hash}`, new Response(list, { headers: { "Content-Type": "application/octet-stream" } }));
  return { content: JSON.stringify({ set: { url: `https://blossom.invalid/${hash}`, key, nonce, hash } }), entries };
}

async function seedScripted(p: ScriptedSeedPayload): Promise<ScriptedSeedResult> {
  const sk = hexToBytes(p.sk);
  const signer = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, sk) };
  const self = finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, sk).pubkey;
  localStorage.setItem(`armada:relay-prompt-shown:${self}`, "1");

  const minted: Community[] = [];
  const results: ScriptedSeedResult["communities"] = [];
  const nowMs = Date.now();

  for (const spec of p.communities) {
    const { community, generalChannelId } = mintCommunity(spec.name, self, ["wss://relay.invalid"]);
    const control = currentControlWriteGroup(community);
    const channelIds = spec.channels.map((_, i) => (i === 0 ? generalChannelId : random32()));
    const common = { actorPubkey: self, version: 1n };

    const roles = (spec.roles ?? []).map((r, i) => ({
      role: {
        roleId: bytesToHex(random32()),
        name: r.name,
        position: i + 1,
        permissions: 0n,
        scope: { kind: "server" as const },
        color: hexToColor(r.color),
        ...(r.hoist ? { display: true } : {}),
      },
      members: r.members,
    }));
    const operatorSk = spec.metadataBy ? hexToBytes(spec.metadataBy) : undefined;
    const operator = operatorSk ? finalizeEvent({ kind: 1, content: "", tags: [], created_at: 0 }, operatorSk).pubkey : undefined;
    if (operator) {
      roles.push({
        role: {
          roleId: bytesToHex(random32()),
          name: "Admin",
          position: roles.length + 1,
          permissions: Permissions.MANAGE_METADATA,
          scope: { kind: "server" as const },
          color: hexToColor("#5865f2"),
        },
        members: [operator],
      });
    }
    const grants = new Map<string, string[]>();
    for (const { role, members } of roles) {
      for (const m of members) grants.set(m, [...(grants.get(m) ?? []), role.roleId]);
    }

    const metadata = {
      name: spec.name,
      relays: community.relays,
      ...(spec.description ? { description: spec.description } : {}),
      ...(spec.iconSvg ? { icon: await seedIcon(spec.iconSvg) } : {}),
      ...(spec.bannerSvg ? { banner: await seedIcon(spec.bannerSvg) } : {}),
    };
    const genesis = [
      ...(operator ? [] : [buildMetadataEdition(community.id, metadata, common)]),
      ...spec.channels.map((ch, i) => {
        let metadata = withChannelCategory({ name: ch.name, private: false }, ch.category);
        if (ch.forum) metadata = withChannelView(metadata, "forum");
        return buildChannelEdition(channelIds[i], metadata, common);
      }),
      ...roles.map(({ role }) => buildRoleEdition(role, common)),
      ...[...grants].map(([member, roleIds]) => buildGrantEdition(community.id, { member, roleIds }, common)),
    ];
    const emojiSet = spec.emoji?.length ? await seedEmojiSet(spec.emoji) : undefined;
    if (emojiSet) genesis.push(buildEmojiSetEdition(community.id, emojiSet.content, common));
    const emojiByCode = new Map((emojiSet?.entries ?? []).map((e) => [e.shortcode, e]));
    const opened = await Promise.all(genesis.map(async (r) => openWrap(await sealEdition(r, control, signer), control)));
    if (operatorSk && operator) {
      // The operator's edition cites the Grant it acts under.
      const grant = opened.map((o) => parseEdition(o)).find((e) => bytesToHex(e.entityId) === bytesToHex(grantLocator(community.id, hexToBytes(operator))));
      if (!grant) throw new Error("the operator's Grant wasn't written");
      const authority = { entityId: grant.entityId, version: grant.version, editionHash: grant.selfHash };
      const operatorSigner = { signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, operatorSk) };
      const edition = buildMetadataEdition(community.id, metadata, { actorPubkey: operator, version: 1n, authority });
      opened.push(openWrap(await sealEdition(edition, control, operatorSigner), control));
    }
    await writeOpened(community.idHex, opened, "control", { refounded: false });
    const details = opened
      .map((o) => parseEdition(o))
      .filter((e) => e.vsk === "0" && bytesToHex(e.entityId) === community.idHex)
      .sort((a, b) => Number(b.version - a.version))[0];
    const metadataHead = { version: details.version.toString(), hash: bytesToHex(details.selfHash), content: details.content };

    // Chat, in script order so a key is always defined before it is pointed at.
    const byKey = new Map<string, NostrRumor>();
    const batch: OpenedChat[] = [];
    for (const m of spec.messages) {
      const kind = m.kind ?? 9;
      const channelIdHex = bytesToHex(channelIds[m.channel]);
      const tags = [...channelBindingTags(channelIdHex, 0n)];
      const target = m.target ? byKey.get(m.target) : undefined;
      if (m.target && !target) throw new Error(`unknown target ${m.target}`);
      if (kind === KIND_COMMENT && target) tags.push(...buildConcordCommentTags(target));
      if (kind === KIND_REACTION && target) tags.push(["e", target.id], ["p", target.pubkey]);
      if (kind === 5 && target) tags.push(["e", target.id], ["k", String(target.kind)]);
      if (m.quote) {
        const parent = byKey.get(m.quote);
        if (!parent) throw new Error(`unknown quote ${m.quote}`);
        tags.push(["q", parent.id, "", parent.pubkey]);
      }
      if (m.tags) tags.push(...m.tags);
      for (const code of m.emoji ?? []) {
        const entry = emojiByCode.get(code);
        if (!entry) throw new Error(`unknown emoji ${code}`);
        tags.push(...emojiTags(entry));
      }
      const ms = nowMs - m.agoSec * 1000;
      const rumor = buildRumor({ kind, content: m.content, tags, pubkey: m.author, ms });
      if (m.key) byKey.set(m.key, rumor);
      batch.push({
        rumorId: rumor.id,
        author: m.author,
        kind,
        content: m.content,
        tags: rumor.tags,
        ms,
        createdAt: rumor.created_at,
        channelIdHex,
        epoch: 0n,
      });
    }
    await writeRumors(community.idHex, batch);

    minted.push(community);
    results.push({
      communityId: community.idHex,
      channelIds: channelIds.map(bytesToHex),
      metadataHead,
      ids: Object.fromEntries([...byKey].map(([k, r]) => [k, r.id])),
    });
  }

  await writeMembership(minted, sk, self);
  return { communities: results };
}

window.__armadaSeedConcord = seed;
window.__armadaGateWorld = gateWorld;
window.__armadaSeedConcordMany = seedMany;
window.__armadaSeedConcordScript = seedScripted;
window.__armadaConcordCoverage = concordCoverage;
