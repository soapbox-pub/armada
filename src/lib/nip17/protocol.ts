/**
 * NIP-17 private DMs — standard, interoperable NIP-59 pipeline:
 *
 *   rumor(unsigned kind 14/15/7/5, real author, real created_at)
 *     └ seal(kind 13, signed by the sender, nip44 to the recipient, backdated)
 *         └ wrap(kind 1059, ["p", recipient], backdated, single-use ephemeral key)
 *
 * Groups: more than one `p` on the rumor; one seal+wrap per participant (plus
 * self), each to their kind-10050 inbox. A wrap's outer tags are the recipient's `p`
 * and, where set, `expiration`: anything more tells relays what the wrap hides.
 *
 * Disappearing messages (Armada extension, {@link KIND_DM_TIMER}): NIP-40
 * `expiration` is stamped on rumor, seal AND wrap, so relays can drop the wrap
 * and readers learn the deadline after decryption. Enforced client-side at
 * {@link openDmWrap} and on every read; absolute deadline (`sent_at + timer`).
 */

import { getConversationKey, encrypt as nip44Encrypt } from "nostr-tools/nip44";
import { generateSecretKey, getEventHash } from "nostr-tools/pure";
import type { EventTemplate, NostrEvent, UnsignedEvent } from "nostr-tools/pure";

import { forgetDecrypt } from "@/lib/decryptCache";
import { finalizePowEvent } from "@/lib/pow";
import { isRemovedMessageId } from "@/lib/removedMessages";

import type { NostrRumor } from "@/lib/nostrRumor";

import { dmPeersOf } from "./conversation";
import { nowSecs } from "@/lib/relayClock";
import { withTextSpanTags } from "@/lib/textSpans/tags";
import { withEditedAttachments } from "@/lib/editedAttachments";
import { assertSignedBy } from "@/lib/signedEvent";

/** NIP-17 chat message rumor. */
export const KIND_DM_CHAT = 14;
/** NIP-17 file message rumor. */
export const KIND_DM_FILE = 15;
/** NIP-25 reaction rumor (NIP-17 allows reactions in the encrypted chat). */
export const KIND_DM_REACTION = 7;
/** NIP-09 delete rumor (wrapped into the conversation per NIP-17). */
export const KIND_DM_DELETE = 5;
/**
 * Disappearing-messages timer change (Armada extension, NIP-17 ⊕ NIP-40). Newest
 * wins; `0` = off. Tags: peer `p` + `["timer", "<seconds>"]`; empty content.
 * Never expires itself — it's shared conversation state.
 */
export const KIND_DM_TIMER = 1740;
/**
 * Pin state of one message (Armada extension), numbered as NIP-29's pin kind
 * (`update-pin-list`). Not its full-list form: a gift wrap can be neither replaced nor
 * deleted, so one rumor names one message. Tags: peer `p` + `["e", <rumor id>]`, content
 * `"pin"` or `"unpin"`; per target the newest rumor from any participant wins. Carries
 * the target's NIP-40 `expiration`, so it never outlives it.
 */
export const KIND_DM_PIN = 9010;
/**
 * Typing indicator (Armada extension; same kind as Concord's, CORD-02 Appendix B).
 * Empty content, peer `p`, no expiration. NOT in {@link DM_RUMOR_KINDS}: never stored.
 */
export const KIND_DM_TYPING = 23311;
/** NIP-59 seal. */
export const KIND_DM_SEAL = 13;
/** NIP-59 gift wrap. */
export const KIND_DM_WRAP = 1059;
/**
 * Voice-call signal (Armada extension; see `src/lib/dmCall.ts`). Content is the
 * phase ("offer", "answer", "decline", "end"); tags carry the call binding.
 * Rides the ephemeral 21059 wrap so no record of a call is stored anywhere
 * (trade-off: no missed-call record on devices offline during the ring).
 * NOT in {@link DM_RUMOR_KINDS}.
 */
export const KIND_DM_CALL = 23314;
/**
 * Ephemeral gift wrap (Armada extension, mirroring Concord's 21059): relays
 * broadcast but don't store, so live signals don't pile up in inboxes. Inner
 * seal is standard NIP-59.
 */
export const KIND_DM_WRAP_EPHEMERAL = 21059;

/** How long a typing signal stays live before it ages out. */
export const TYPING_WINDOW_SECS = 30;

/**
 * In-chat app state (as Concord, CORD-02 Appendix B). Stored like any DM rumor
 * but read by {@link queryDm17Webxdc}, not thread reads.
 */
export const KIND_DM_WEBXDC = 3310;

/**
 * Vector's DM peer-signal kind. Processed live only (it names a session-bound
 * transport address), never stored or queried directly.
 */
export const KIND_DM_PEER_SIGNAL = 30078;

/** Every rumor kind the DM plane stores and folds. */
export const DM_RUMOR_KINDS = [
  KIND_DM_DELETE,
  KIND_DM_REACTION,
  KIND_DM_CHAT,
  KIND_DM_FILE,
  KIND_DM_TIMER,
  KIND_DM_PIN,
  KIND_DM_WEBXDC,
];

/**
 * Kinds a thread read asks for: everything stored except app state and pins,
 * which have their own reads and would compete for the thread filter's single `limit`.
 */
export const DM_THREAD_KINDS = DM_RUMOR_KINDS.filter((kind) => kind !== KIND_DM_WEBXDC && kind !== KIND_DM_PIN);

/** NIP-59: outer (seal + wrap) timestamps are tweaked into the past, ≤ 2 days. */
export const MAX_WRAP_BACKDATE_SECS = 2 * 24 * 60 * 60;

/** NIP-44 hard plaintext cap; a lenient publisher mints undecryptable events. */
const NIP44_MAX_PLAINTEXT = 65_535;

function tweakedPast(): number {
  return nowSecs() - Math.floor(Math.random() * MAX_WRAP_BACKDATE_SECS);
}

/** NIP-40 deadline (unix seconds), or undefined. Malformed values count as absent so garbage can't hide a message. */
export function expirationOf(tags: readonly string[][]): number | undefined {
  const raw = tags.find(([name]) => name === "expiration")?.[1];
  if (raw === undefined) return undefined;
  const secs = Number(raw);
  return Number.isFinite(secs) ? secs : undefined;
}

/** Whether these tags carry a NIP-40 deadline that has already passed. */
export function isExpired(tags: readonly string[][], now = nowSecs()): boolean {
  const at = expirationOf(tags);
  return at !== undefined && at <= now;
}

/** Append a NIP-40 `expiration` tag when `expiresAt` is set (else pass through). */
export function withExpiration(tags: string[][], expiresAt?: number): string[][] {
  return expiresAt === undefined ? tags : [...tags, ["expiration", String(Math.floor(expiresAt))]];
}

/** What sending/opening a NIP-17 DM needs (every nip44-capable login has it). */
export interface Dm17Signer {
  signEvent(template: EventTemplate): Promise<NostrEvent>;
  nip44?: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    /** `cache: false` asks a caching signer not to persist this plaintext (expiring envelopes). */
    decrypt(pubkey: string, ciphertext: string, opts?: { cache?: boolean }): Promise<string>;
  };
}

/** Unsigned DM rumor with the REAL author and time; only seal/wrap are backdated. */
export function buildDmRumor(opts: {
  kind: number;
  content: string;
  tags: string[][];
  pubkey: string;
  createdAt?: number;
}): NostrRumor {
  const unsigned: UnsignedEvent = {
    kind: opts.kind,
    content: opts.content,
    tags: opts.tags,
    created_at: opts.createdAt ?? nowSecs(),
    pubkey: opts.pubkey,
  };
  return { ...unsigned, id: getEventHash(unsigned) };
}

/**
 * Kind-14 tags: one `p` per receiver (the room), optional `e` reply parent, then
 * extra composer tags. `p` leads so own copies recover the conversation.
 */
export function dmChatTags(
  peers: readonly string[],
  opts?: { replyTo?: string; extraTags?: string[][]; expiresAt?: number },
): string[][] {
  const tags: string[][] = peers.map((peer) => ["p", peer]);
  if (opts?.replyTo) tags.push(["e", opts.replyTo]);
  for (const t of opts?.extraTags ?? []) tags.push(t);
  return withExpiration(tags, opts?.expiresAt);
}

/** Kind-7 reaction tags: `p` set, then NIP-25 `e` target and `k` target-kind. */
export function dmReactionTags(
  peers: readonly string[],
  targetId: string,
  targetKind: number,
  extraTags?: string[][],
  expiresAt?: number,
): string[][] {
  return withExpiration(
    [
      ...peers.map((peer) => ["p", peer]),
      ["e", targetId],
      ["k", String(targetKind)],
      ...(extraTags ?? []),
    ],
    expiresAt,
  );
}

/**
 * Kind-5 delete tags. NEVER expiring: the target may outlive a shorter timer,
 * and an expired tombstone would let it come back.
 */
export function dmDeleteTags(
  peers: readonly string[],
  targetId: string,
  targetKind: number,
): string[][] {
  return [...peers.map((peer) => ["p", peer]), ["e", targetId], ["k", String(targetKind)]];
}

/** Optional webxdc `sendUpdate` fields — a Mini App API contract shared with Concord's 3310 (`useConcordAppSync`). */
export interface DmWebxdcMeta {
  info?: string;
  document?: string;
  summary?: string;
}

/** Kind-3310 Mini App state tags: `p` set, session `i` tag, then {@link DmWebxdcMeta}. */
export function dmWebxdcTags(
  peers: readonly string[],
  uuid: string,
  opts?: DmWebxdcMeta & { expiresAt?: number },
): string[][] {
  const tags: string[][] = [...peers.map((peer) => ["p", peer]), ["i", uuid]];
  if (opts?.info) tags.push(["info", opts.info]);
  if (opts?.document) tags.push(["document", opts.document]);
  if (opts?.summary) tags.push(["summary", opts.summary]);
  return withExpiration(tags, opts?.expiresAt);
}

/** The two rumors that make one optional NIP-17 edit operation. */
export interface DmEditRumors {
  /** New kind-14 message with the edited content at the original timestamp. */
  replacement: NostrRumor;
  /** Kind-5 tombstone for the superseded message. */
  deletion: NostrRumor;
}

/**
 * NIP-17 edit: delete the old rumor and publish a new kind 14 with the SAME
 * `created_at`, keeping room/reply/media/expiration tags. Clients without edit
 * support see a deletion plus a message.
 */
export function buildDmEditRumors(
  original: NostrRumor,
  peers: readonly string[],
  content: string,
  editedAt = nowSecs(),
  /** The edited text's colour and time spans: the original's count the old text's code points. */
  spanTags: readonly string[][] = [],
  /** The whole attachment set, when the edit changed it (`attachmentEditTags`). */
  attachmentTags: readonly string[][] = [],
): DmEditRumors {
  if (original.kind !== KIND_DM_CHAT) throw new Error("Only NIP-17 chat messages can be edited");

  const editTimestamp = Math.floor(editedAt);
  const replacement = buildDmRumor({
    kind: KIND_DM_CHAT,
    content,
    tags: [
      ...withTextSpanTags(withEditedAttachments(original.tags.filter(([name]) => name !== "edited"), attachmentTags), spanTags),
      ["edited", String(editTimestamp)],
    ],
    pubkey: original.pubkey,
    createdAt: original.created_at,
  });
  const deletion = buildDmRumor({
    kind: KIND_DM_DELETE,
    content: "",
    tags: dmDeleteTags(peers, original.id, original.kind),
    pubkey: original.pubkey,
    createdAt: editTimestamp,
  });

  return { replacement, deletion };
}

/** Tags for a kind-1740 timer-change rumor. `seconds` of 0 turns it off. */
export function dmTimerTags(peers: readonly string[], seconds: number): string[][] {
  return [
    ...peers.map((peer) => ["p", peer]),
    ["timer", String(Math.max(0, Math.floor(seconds)))],
  ];
}

/** Tags for a pin-state rumor ({@link KIND_DM_PIN}); `expiresAt` is the target's own deadline. */
export function dmPinTags(peers: readonly string[], targetId: string, expiresAt?: number): string[][] {
  const tags = [...peers.map((peer) => ["p", peer]), ["e", targetId]];
  if (expiresAt !== undefined) tags.push(["expiration", String(expiresAt)]);
  return tags;
}

/** One pinned message as {@link foldDmPins} reports it. */
export interface DmPin {
  targetId: string;
  /** Who pinned it, and when (unix seconds). */
  by: string;
  pinnedAt: number;
}

/**
 * Current pins from a conversation's pin-state rumors, newest pin first. Per target
 * the newest rumor wins (ties by id, so every reader agrees); malformed ones are skipped.
 */
export function foldDmPins(
  rumors: readonly { id: string; pubkey: string; created_at: number; content: string; tags: readonly string[][] }[],
): DmPin[] {
  const latest = new Map<string, (typeof rumors)[number]>();
  for (const r of rumors) {
    if (r.content !== "pin" && r.content !== "unpin") continue;
    const target = r.tags.find(([name, value]) => name === "e" && value)?.[1];
    if (!target) continue;
    const prev = latest.get(target);
    if (!prev || r.created_at > prev.created_at || (r.created_at === prev.created_at && r.id > prev.id)) {
      latest.set(target, r);
    }
  }
  const out: DmPin[] = [];
  for (const [targetId, r] of latest) {
    if (r.content === "pin") out.push({ targetId, by: r.pubkey, pinnedAt: r.created_at });
  }
  return out.sort((a, b) => b.pinnedAt - a.pinnedAt || (a.targetId < b.targetId ? -1 : 1));
}

/**
 * Kind-23311 typing tags: just the `p` set. No `expiration`: freshness is
 * `created_at` vs {@link TYPING_WINDOW_SECS}.
 */
export function dmTypingTags(peers: readonly string[]): string[][] {
  return peers.map((peer) => ["p", peer]);
}

/** Timer seconds (0 = off) from a kind-1740 rumor; undefined if malformed (never read as "off"). */
export function dmTimerSeconds(rumor: { tags: readonly string[][] }): number | undefined {
  const raw = rumor.tags.find(([name]) => name === "timer")?.[1];
  if (raw === undefined) return undefined;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs >= 0 ? Math.floor(secs) : undefined;
}

/**
 * Seal a rumor to one recipient (kind 13, nip44, backdated) with the sender's
 * real identity. Self-copy passes the sender's own pubkey. NIP-40 `expiration`
 * propagates onto the seal.
 */
export async function sealDmRumor(
  rumor: NostrRumor,
  recipientPk: string,
  signer: Dm17Signer,
): Promise<NostrEvent> {
  if (!signer.nip44) throw new Error("This signer can't send private messages (NIP-44 unsupported).");
  const json = JSON.stringify(rumor);
  if (new TextEncoder().encode(json).length > NIP44_MAX_PLAINTEXT) {
    throw new Error("Message is too large to encrypt.");
  }
  return assertSignedBy(await signer.signEvent({
    kind: KIND_DM_SEAL,
    content: await signer.nip44.encrypt(recipientPk, json),
    tags: withExpiration([], expirationOf(rumor.tags)),
    created_at: tweakedPast(),
  }), rumor.pubkey, KIND_DM_SEAL);
}

/** Wrap a seal with a single-use key; opens with standard `nip44.decrypt(wrap.pubkey, content)`. */
export function wrapDmSeal(
  seal: NostrEvent,
  recipientPk: string,
  /** `pow`: NIP-13 bits at least, where the recipient's inbox relays ask for work. */
  opts?: { expiresAt?: number; pow?: number },
): Promise<NostrEvent> {
  const wrapSk = generateSecretKey();
  const convKey = getConversationKey(wrapSk, recipientPk);
  const tags: string[][] = [["p", recipientPk]];
  // The outer NIP-40 tag is the only expiry a relay can act on.
  return finalizePowEvent(
    {
      kind: KIND_DM_WRAP,
      content: nip44Encrypt(JSON.stringify(seal), convKey),
      tags: withExpiration(tags, opts?.expiresAt ?? expirationOf(seal.tags)),
      created_at: tweakedPast(),
    },
    wrapSk,
    opts?.pow,
  );
}

/**
 * Ephemeral (kind-21059) variant of {@link wrapDmSeal}. NOT backdated: it's
 * never stored, is stale after {@link TYPING_WINDOW_SECS}, and some relays drop
 * far-past events.
 */
export function wrapDmSealEphemeral(seal: NostrEvent, recipientPk: string): Promise<NostrEvent> {
  const wrapSk = generateSecretKey();
  return finalizePowEvent(
    {
      kind: KIND_DM_WRAP_EPHEMERAL,
      content: nip44Encrypt(JSON.stringify(seal), getConversationKey(wrapSk, recipientPk)),
      tags: [["p", recipientPk]],
      created_at: nowSecs(),
    },
    wrapSk,
  );
}

/** A fully-opened, verified DM rumor, attributed to its conversation. */
export interface OpenedDm {
  /** Rumor id (NIP-01 hash): message id, dedup and display key. */
  rumorId: string;
  /** Verified author (the seal's signer, equal to the rumor's pubkey). */
  author: string;
  kind: number;
  content: string;
  tags: string[][];
  createdAt: number;
  /** Participants from the viewer's side (see {@link dmPeersOf}). */
  peers: string[];
  wrapId: string;
  /**
   * When it arrived here (unix s), where that differs from `createdAt` by more than
   * `ARRIVAL_SKEW_SECS`: its sender's clock was off. See `dm17Store.ts`.
   */
  arrivedAt?: number;
}

/** When a message counts as sent for order, unread and notifications: on arrival, where it was recorded. */
export function dmAt(opened: Pick<OpenedDm, "createdAt" | "arrivedAt">): number {
  return opened.arrivedAt ?? opened.createdAt;
}

type DmOrderRow = Pick<OpenedDm, "rumorId" | "author" | "createdAt" | "arrivedAt">;

/**
 * Each row's place in a thread: its {@link dmAt}, but never before an earlier-dated
 * message by the same author. Arrival is taken only past a skew threshold, so one
 * sender's burst can mix arrival and own dates, and per-message latency would invert it.
 */
export function dmOrderTimes(rows: readonly DmOrderRow[]): Map<string, number> {
  const byAuthor = new Map<string, DmOrderRow[]>();
  for (const row of rows) {
    const list = byAuthor.get(row.author);
    if (list) list.push(row);
    else byAuthor.set(row.author, [row]);
  }
  const out = new Map<string, number>();
  for (const list of byAuthor.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt || (a.rumorId < b.rumorId ? -1 : 1));
    let floor = -Infinity;
    for (const row of list) {
      floor = Math.max(floor, dmAt(row));
      out.set(row.rumorId, floor);
    }
  }
  return out;
}

/** `rows` in thread order (see {@link dmOrderTimes}), sorted in place. */
export function sortDmThread<T extends DmOrderRow>(rows: T[]): T[] {
  const at = dmOrderTimes(rows);
  return rows.sort((a, b) =>
    at.get(a.rumorId)! - at.get(b.rumorId)! || a.createdAt - b.createdAt || (a.rumorId < b.rumorId ? -1 : 1));
}

/** The NIP-40 deadline this opened rumor disappears at, if any. */
export function dmExpiresAt(opened: Pick<OpenedDm, "tags">): number | undefined {
  return expirationOf(opened.tags);
}

/** Reject rumors claiming to be from further in the future than this. */
const MAX_FUTURE_SKEW_SECS = 3600;

/**
 * Open a kind-1059 (or, via `opts.wrapKind`, 21059) wrap addressed to `self`.
 * Returns the verified rumor or undefined; rumor kinds are not filtered. Checks:
 * rumor pubkey == seal signer (NIP-59; NIP-44 AEAD already authenticates the
 * seal), and rumor id == its NIP-01 hash. An expired NIP-40 tag at ANY level
 * rejects the envelope before it can be persisted, and expiring envelopes skip
 * the signer's persistent decrypt cache.
 */
export async function openDmWrap(
  wrap: NostrEvent,
  signer: Pick<Dm17Signer, "nip44">,
  self: string,
  opts?: {
    wrapKind?: number;
    cache?: boolean;
    rejected?: (why: string) => void;
    /** The signer's decrypt of the wrap or seal threw: told what it threw. */
    signerFailed?: (error: unknown) => void;
  },
): Promise<OpenedDm | undefined> {
  // Why a wrap didn't open, for the sync trace.
  const no = (why: string): undefined => {
    opts?.rejected?.(why);
    return undefined;
  };
  if (wrap.kind !== (opts?.wrapKind ?? KIND_DM_WRAP)) return no("not a wrap");
  if (!signer.nip44) return no("signer lacks NIP-44");
  const now = nowSecs();
  if (isExpired(wrap.tags, now)) return no("expired");
  let step = "wrap";
  try {
    // `cache: false` (ephemeral plane) also skips the signer's persistent decrypt cache.
    const wrapCache = opts?.cache !== false && expirationOf(wrap.tags) === undefined;
    const seal = JSON.parse(
      await signer.nip44.decrypt(wrap.pubkey, wrap.content, { cache: wrapCache }),
    ) as NostrEvent;
    if (seal.kind !== KIND_DM_SEAL || typeof seal.pubkey !== "string") return no("not a seal");
    if (!Array.isArray(seal.tags)) return no("malformed seal");
    if (isExpired(seal.tags, now)) return no("expired");

    step = "seal";
    const sealCache = wrapCache && expirationOf(seal.tags) === undefined;
    const rumor = JSON.parse(
      await signer.nip44.decrypt(seal.pubkey, seal.content, { cache: sealCache }),
    ) as NostrRumor;
    step = "rumor";
    if (rumor.pubkey !== seal.pubkey) return no("rumor not by the seal's signer");
    if (typeof rumor.kind !== "number" || typeof rumor.content !== "string") return no("malformed rumor");
    if (!Array.isArray(rumor.tags) || typeof rumor.created_at !== "number") return no("malformed rumor");
    if (rumor.created_at > now + MAX_FUTURE_SKEW_SECS) return no("dated in the future");
    if (isExpired(rumor.tags, now)) return no("expired");

    const computedId = getEventHash({
      kind: rumor.kind,
      content: rumor.content,
      tags: rumor.tags,
      created_at: rumor.created_at,
      pubkey: rumor.pubkey,
    });
    if (rumor.id !== undefined && rumor.id !== computedId) return no("rumor id mismatch");
    // Removed from this device: what opening it just cached goes too.
    if (isRemovedMessageId(computedId)) {
      await Promise.all([
        forgetDecrypt(self, "nip44", wrap.pubkey, wrap.content),
        forgetDecrypt(self, "nip44", seal.pubkey, seal.content),
      ]);
      return no("removed from this device");
    }

    const peers = dmPeersOf(rumor, self);
    if (!peers) return no("no conversation");

    return {
      rumorId: computedId,
      author: rumor.pubkey,
      kind: rumor.kind,
      content: rumor.content,
      tags: rumor.tags,
      createdAt: rumor.created_at,
      peers,
      wrapId: wrap.id,
    };
  } catch (error) {
    // A parse error's message quotes the plaintext it stopped at, so only the layer is named.
    if (error instanceof SyntaxError) return no(`${step} not JSON`);
    if (step !== "rumor") opts?.signerFailed?.(error);
    // The signer's own words (a timeout, a bunker's refusal), cut short.
    const why = error instanceof Error ? error.message : String(error);
    return no(`${step} failed: ${why.slice(0, 80)}`);
  }
}
