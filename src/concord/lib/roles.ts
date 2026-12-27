/**
 * Concord roles & permissions — CORD-04.
 *
 * READ access is key possession; WRITE authority is rank in the owner-rooted
 * Roster. Bit positions are FROZEN wire format. `permissions` is written as a
 * DECIMAL STRING (JSON numbers lose precision past 2^53); either form is read.
 */

import { parseStrictObject, strictUint } from "@/concord/lib/strictJson";
import { t } from "@/i18n/intl";

export const Permissions = {
  MANAGE_ROLES: 1n << 0n,
  MANAGE_CHANNELS: 1n << 1n,
  MANAGE_METADATA: 1n << 2n,
  KICK: 1n << 3n,
  BAN: 1n << 4n,
  MANAGE_MESSAGES: 1n << 5n,
  CREATE_INVITE: 1n << 6n,
  // 1<<7 RETIRED (was MANAGE_INVITES).
  VIEW_AUDIT_LOG: 1n << 8n,
  MENTION_EVERYONE: 1n << 9n,
  /** Edit the Community's Emoji Set (CORD-04 §11). */
  MANAGE_EMOJI: 1n << 10n,
  PIN_MESSAGES: 1n << 11n,
  // Reserved: MANAGE_EVENTS=1<<12.
  // Channel permissions (CORD-04 §3, §8): what a member may do IN a Channel.
  VIEW_CHANNEL: 1n << 13n,
  SEND_MESSAGES: 1n << 14n,
  SEND_IN_THREADS: 1n << 15n,
  ATTACH_FILES: 1n << 16n,
  ADD_REACTIONS: 1n << 17n,
  READ_MESSAGE_HISTORY: 1n << 18n,
  CONNECT: 1n << 19n,
  SPEAK: 1n << 20n,
  VIDEO: 1n << 21n,
  PRIORITY_SPEAKER: 1n << 22n,
  MUTE_MEMBERS: 1n << 23n,
  DEAFEN_MEMBERS: 1n << 24n,
  MOVE_MEMBERS: 1n << 25n,
  MODERATE_MEMBERS: 1n << 26n,
  // Reserved: BYPASS_SLOWMODE=1<<27, CREATE_PRIVATE_THREADS=1<<30.
  MANAGE_NICKNAMES: 1n << 28n,
  CHANGE_NICKNAME: 1n << 29n,
  /** Lock, retitle and retag a forum's posts: the bit CORD-04 §3 reserves by name, as Vector claims it. */
  MANAGE_THREADS: 1n << 31n,
} as const;

/** Every bit a u64 permission field holds: the owner holds them all, in every Channel. */
export const ALL_PERMISSIONS = (1n << 64n) - 1n;

/**
 * The bits an overwrite may touch (CORD-04 §8): MANAGE_MESSAGES, bits 13 to 26 and
 * MANAGE_THREADS, which Vector's overwrites carry. Everything else, staff bits above
 * all, means the same in every Channel.
 */
export const OVERWRITABLE =
  Permissions.MANAGE_MESSAGES |
  Permissions.VIEW_CHANNEL |
  Permissions.SEND_MESSAGES |
  Permissions.SEND_IN_THREADS |
  Permissions.ATTACH_FILES |
  Permissions.ADD_REACTIONS |
  Permissions.READ_MESSAGE_HISTORY |
  Permissions.CONNECT |
  Permissions.SPEAK |
  Permissions.VIDEO |
  Permissions.PRIORITY_SPEAKER |
  Permissions.MUTE_MEMBERS |
  Permissions.DEAFEN_MEMBERS |
  Permissions.MOVE_MEMBERS |
  Permissions.MODERATE_MEMBERS |
  Permissions.MANAGE_THREADS;

/** What the switching `@everyone` holds (CORD-04 §3): the chat and voice basics, and their own Nickname. */
export const EVERYONE_DEFAULT =
  Permissions.VIEW_CHANNEL |
  Permissions.SEND_MESSAGES |
  Permissions.SEND_IN_THREADS |
  Permissions.ATTACH_FILES |
  Permissions.ADD_REACTIONS |
  Permissions.READ_MESSAGE_HISTORY |
  Permissions.CONNECT |
  Permissions.SPEAK |
  Permissions.VIDEO |
  Permissions.CHANGE_NICKNAME;

/** Beneath every Role: `@everyone`'s place, and a roleless member's (u32::MAX, as Vector). */
export const BENEATH_EVERY_ROLE = 0xffffffff;

/**
 * Every currently-defined management bit (an "Admin" role). No all-powerful bit:
 * new permissions aren't inherited (CORD-04 §3).
 */
export const ADMIN_ALL =
  Permissions.MANAGE_ROLES |
  Permissions.MANAGE_CHANNELS |
  Permissions.MANAGE_METADATA |
  Permissions.KICK |
  Permissions.BAN |
  Permissions.MANAGE_MESSAGES |
  Permissions.CREATE_INVITE |
  Permissions.VIEW_AUDIT_LOG |
  Permissions.MENTION_EVERYONE |
  Permissions.PIN_MESSAGES |
  Permissions.MANAGE_EMOJI;

/** Management bits (everything but the purely-social MENTION_EVERYONE). */
export const MANAGEMENT_MASK = ADMIN_ALL & ~Permissions.MENTION_EVERYONE;

/**
 * STAFF bits (CORD-04 §3): permissions whose actions are Control Plane editions.
 * Holders (and the owner) get the `control_root` write key (CORD-02 §2).
 */
export const STAFF_MASK =
  Permissions.MANAGE_ROLES |
  Permissions.MANAGE_CHANNELS |
  Permissions.MANAGE_METADATA |
  Permissions.BAN |
  Permissions.CREATE_INVITE |
  Permissions.PIN_MESSAGES |
  Permissions.MANAGE_EMOJI;

/** Protocol-wide name cap: 64 bytes of UTF-8 (roles, channels, community name). */
export const NAME_MAX_BYTES = 64;
/** A member holds at most 64 Roles; a Community carries at most 100 (CORD-04 §2). */
export const MAX_ROLES_PER_MEMBER = 64;
export const MAX_ROLES_PER_COMMUNITY = 100;

export function permsContain(perms: bigint, bits: bigint): boolean {
  return (perms & bits) === bits;
}

export function isManagement(perms: bigint): boolean {
  return (perms & MANAGEMENT_MASK) !== 0n;
}

/** Human-facing labels for the assignable permission bits, in display order (formatted on read). */
export const PERMISSION_LABELS: Array<{
  bit: bigint;
  readonly label: string;
  readonly hint: string;
  /** Only meaningful on the vsk-13 Roster (CORD-04 §3): a legacy editor doesn't offer it. */
  rankedRoles?: true;
}> = [
  {
    bit: Permissions.MANAGE_ROLES,
    get label() {
      return t({ id: "concordRoles.permission.manageRoles.label", defaultMessage: "Manage roles" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.manageRoles.hint", defaultMessage: "Create roles and assign them to members." });
    },
  },
  {
    bit: Permissions.MANAGE_CHANNELS,
    get label() {
      return t({ id: "concordRoles.permission.manageChannels.label", defaultMessage: "Manage channels" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.manageChannels.hint", defaultMessage: "Create, rename, and delete channels." });
    },
  },
  {
    bit: Permissions.MANAGE_METADATA,
    get label() {
      return t({ id: "concordRoles.permission.manageCommunity.label", defaultMessage: "Manage community" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.manageCommunity.hint", defaultMessage: "Edit name, description, logo, banner." });
    },
  },
  {
    bit: Permissions.KICK,
    get label() {
      return t({ id: "concordRoles.permission.kickMembers.label", defaultMessage: "Kick members" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.kickMembers.hint", defaultMessage: "Remove members (they can rejoin via invite)." });
    },
  },
  {
    bit: Permissions.BAN,
    get label() {
      return t({ id: "concordRoles.permission.banMembers.label", defaultMessage: "Ban members" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.banMembers.hint", defaultMessage: "Ban members and rotate keys to lock them out." });
    },
  },
  {
    bit: Permissions.MANAGE_MESSAGES,
    get label() {
      return t({ id: "concordRoles.permission.manageMessages.label", defaultMessage: "Manage messages" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.manageMessages.hint", defaultMessage: "Hide other members' messages." });
    },
  },
  {
    bit: Permissions.PIN_MESSAGES,
    get label() {
      return t({ id: "concordRoles.permission.pinMessages.label", defaultMessage: "Pin messages" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.pinMessages.hint", defaultMessage: "Pin messages so everyone sees them, including members who join later." });
    },
  },
  {
    bit: Permissions.MANAGE_EMOJI,
    get label() {
      return t({ id: "concordRoles.permission.manageEmoji.label", defaultMessage: "Manage emoji" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.manageEmoji.hint", defaultMessage: "Add, rename, and remove the community's custom emoji." });
    },
  },
  {
    bit: Permissions.CREATE_INVITE,
    get label() {
      return t({ id: "concordRoles.permission.createInvites.label", defaultMessage: "Create invites" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.createInvites.hint", defaultMessage: "Mint public invite links." });
    },
  },
  {
    bit: Permissions.MENTION_EVERYONE,
    get label() {
      return t({ id: "concordRoles.permission.mentionEveryone.label", defaultMessage: "Mention everyone" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.mentionEveryone.hint", defaultMessage: "Use @everyone." });
    },
  },
  {
    bit: Permissions.VIEW_CHANNEL,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.viewChannels.label", defaultMessage: "View channels" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.viewChannels.hint", defaultMessage: "See channels and read their messages." });
    },
  },
  {
    bit: Permissions.SEND_MESSAGES,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.sendMessages.label", defaultMessage: "Send messages" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.sendMessages.hint", defaultMessage: "Post in channels." });
    },
  },
  {
    bit: Permissions.SEND_IN_THREADS,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.sendInThreads.label", defaultMessage: "Reply in threads" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.sendInThreads.hint", defaultMessage: "Post replies in threads." });
    },
  },
  {
    bit: Permissions.ATTACH_FILES,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.attachFiles.label", defaultMessage: "Attach files" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.attachFiles.hint", defaultMessage: "Upload images and files." });
    },
  },
  {
    bit: Permissions.ADD_REACTIONS,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.addReactions.label", defaultMessage: "Add reactions" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.addReactions.hint", defaultMessage: "React to messages." });
    },
  },
  {
    bit: Permissions.READ_MESSAGE_HISTORY,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.readHistory.label", defaultMessage: "Read message history" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.readHistory.hint", defaultMessage: "Read what was posted before they joined a channel." });
    },
  },
  {
    bit: Permissions.CONNECT,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.connect.label", defaultMessage: "Join calls" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.connect.hint", defaultMessage: "Join a channel's call." });
    },
  },
  {
    bit: Permissions.SPEAK,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.speak.label", defaultMessage: "Speak" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.speak.hint", defaultMessage: "Be heard in calls." });
    },
  },
  {
    bit: Permissions.VIDEO,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.video.label", defaultMessage: "Video" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.video.hint", defaultMessage: "Share a camera or screen in calls." });
    },
  },
  {
    bit: Permissions.PRIORITY_SPEAKER,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.prioritySpeaker.label", defaultMessage: "Priority speaker" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.prioritySpeaker.hint", defaultMessage: "Be heard over others in calls." });
    },
  },
  {
    bit: Permissions.MUTE_MEMBERS,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.muteMembers.label", defaultMessage: "Mute members" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.muteMembers.hint", defaultMessage: "Mute other members in calls." });
    },
  },
  {
    bit: Permissions.DEAFEN_MEMBERS,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.deafenMembers.label", defaultMessage: "Deafen members" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.deafenMembers.hint", defaultMessage: "Deafen other members in calls." });
    },
  },
  {
    bit: Permissions.MOVE_MEMBERS,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.moveMembers.label", defaultMessage: "Move members" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.moveMembers.hint", defaultMessage: "Move or disconnect members from calls." });
    },
  },
  {
    bit: Permissions.MODERATE_MEMBERS,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.timeoutMembers.label", defaultMessage: "Time out members" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.timeoutMembers.hint", defaultMessage: "Silence members for a while." });
    },
  },
  {
    bit: Permissions.MANAGE_THREADS,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.manageThreads.label", defaultMessage: "Manage threads" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.manageThreads.hint", defaultMessage: "Lock, rename and tag forum posts, and comment on locked ones." });
    },
  },
  {
    bit: Permissions.MANAGE_NICKNAMES,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.manageNicknames.label", defaultMessage: "Manage nicknames" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.manageNicknames.hint", defaultMessage: "Change other members' nicknames." });
    },
  },
  {
    bit: Permissions.CHANGE_NICKNAME,
    rankedRoles: true,
    get label() {
      return t({ id: "concordRoles.permission.changeNickname.label", defaultMessage: "Change nickname" });
    },
    get hint() {
      return t({ id: "concordRoles.permission.changeNickname.hint", defaultMessage: "Set their own nickname here." });
    },
  },
];

export type RoleScope = { kind: "server" } | { kind: "channel"; channelId: string };

export interface Role {
  roleId: string;
  name: string;
  /**
   * Lower = higher authority. The owner is the implicit position 0, never a Role.
   * On the vsk-13 Roster it is the dense rank of {@link Role.rank} among the keys
   * in play, assigned at fold time, so every comparison it answers is the keys'.
   */
  position: number;
  /** The vsk-13 rank key (CORD-04 §3); absent on a legacy Role. */
  rank?: string;
  /** Any member may @mention it (CORD-03 §3, vsk 13). */
  mentionable?: boolean;
  /** Unknown fields, round-tripped by an editor (CORD-02 §6). */
  extra?: Record<string, unknown>;
  permissions: bigint;
  scope: RoleScope;
  /** Cosmetic badge tint; 0 = theme default. */
  color: number;
  /**
   * Hoist into its own member-list section. Armada extension, written only when
   * true; absent on the CORD-04 baseline.
   */
  display?: boolean;
}

/**
 * CORD-04 §3 display order: `position` ascending, ties by lower `role_id`. The
 * tiebreak matters: peers would otherwise order by fold insertion, differing
 * between clients and breaking index-based reorders.
 */
export function byDisplayOrder(a: Role, b: Role): number {
  return a.position - b.position || a.roleId.localeCompare(b.roleId);
}

/** A stock server-scope Admin role: all current management bits, position 1. */
export function adminRole(roleId: string): Role {
  return { roleId, name: "Admin", position: 1, permissions: ADMIN_ALL, scope: { kind: "server" }, color: 0 };
}

/** The moderation bits a stock Moderator holds (people + message management). */
export const MODERATOR_ALL =
  Permissions.KICK | Permissions.BAN | Permissions.MANAGE_MESSAGES | Permissions.MENTION_EVERYONE;

/**
 * A stock Moderator role at position 2, below Admin (1) so Admins may grant it
 * (CORD-04 §3).
 */
export function moderatorRole(roleId: string): Role {
  return { roleId, name: "Moderator", position: 2, permissions: MODERATOR_ALL, scope: { kind: "server" }, color: 0 };
}

// Wire JSON (CORD-04 §2)
interface RoleWire {
  role_id: string;
  name: string;
  position: number;
  /** Decimal string on write; a bare number from an older edition is accepted. */
  permissions: string | number;
  scope: { kind: "server" } | { kind: "channel"; channel_id: string };
  color: number;
  /** Armada hoist extension — present only when true (see {@link Role.display}). */
  display?: boolean;
}

/**
 * Coerce wire `color` to u32 (CORD-04 §2): out-of-range becomes theme default,
 * in-range floats truncate. Stops malformed values round-tripping.
 */
function clampColor(color: unknown): number {
  if (typeof color !== "number" || !Number.isFinite(color)) return 0;
  if (color < 0 || color > 0xffffffff) return 0;
  return Math.trunc(color);
}

export function roleToJSON(role: Role): string {
  const scope: RoleWire["scope"] =
    role.scope.kind === "channel" ? { kind: "channel", channel_id: role.scope.channelId } : { kind: "server" };
  const wire: RoleWire = {
    ...(role.extra ?? {}),
    role_id: role.roleId,
    name: role.name,
    position: role.position,
    permissions: role.permissions.toString(), // always the string form
    scope,
    color: clampColor(role.color),
    ...(role.display === true ? { display: true } : {}),
  };
  return JSON.stringify(wire);
}

/** Integer fields of a legacy Role, read off their source text (see `strictJson.ts`). */
const ROLE_INT_KEYS: ReadonlySet<string> = new Set(["position", "permissions", "color"]);

/**
 * A legacy vsk-1 Role (CORD-04 §2), read as serde reads Vector's `RoleContent`:
 * `name`, `position`, `permissions` and `scope` required, a name past 64 bytes cut.
 */
export function roleFromJSON(json: string): Role | undefined {
  const w = parseStrictObject(json, ROLE_INT_KEYS);
  if (!w || typeof w.role_id !== "string" || !/^[0-9a-f]{64}$/i.test(w.role_id)) return undefined;
  if (typeof w.name !== "string") return undefined;
  const permissions =
    typeof w.permissions === "string" && /^\d+$/.test(w.permissions) ? BigInt(w.permissions) : strictUint(w.permissions, (1n << 64n) - 1n);
  if (permissions === undefined || permissions >= 1n << 64n) return undefined;
  // Position 0 is the owner's alone (CORD-04 §3).
  const position = strictUint(w.position, 0xffffffffn);
  if (position === undefined || position < 1n) return undefined;
  const color = w.color === undefined ? 0n : strictUint(w.color, 0xffffffffn);
  if (color === undefined) return undefined;
  const sc = w.scope as { kind?: unknown; channel_id?: unknown } | null;
  let scope: RoleScope;
  if (sc && typeof sc === "object" && sc.kind === "server") scope = { kind: "server" };
  else if (sc && typeof sc === "object" && sc.kind === "channel" && typeof sc.channel_id === "string") scope = { kind: "channel", channelId: sc.channel_id };
  else return undefined;
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(w)) if (!LEGACY_ROLE_FIELDS.has(k)) extra[k] = v;
  return {
    roleId: w.role_id.toLowerCase(),
    name: cutName(w.name),
    position: Number(position),
    permissions,
    scope,
    color: Number(color),
    ...(w.display === true ? { display: true } : {}),
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
  };
}

/** The vsk-1 Role fields Armada reads; the rest round-trip through {@link Role.extra} (CORD-02 §6). */
const LEGACY_ROLE_FIELDS: ReadonlySet<string> = new Set(["role_id", "name", "position", "permissions", "scope", "color", "display"]);

/** Cut a name past 64 bytes to the last whole character within it (CORD-03 §2, CORD-04 §2). */
export function cutName(name: string): string {
  const enc = new TextEncoder();
  if (enc.encode(name).length <= NAME_MAX_BYTES) return name;
  let out = "";
  for (const ch of name) {
    if (enc.encode(out + ch).length > NAME_MAX_BYTES) break;
    out += ch;
  }
  return out;
}

/**
 * Wire `color` is packed 0xRRGGBB in a u32; 0 = theme default (so pure black is
 * untintable). Returns undefined for 0. Only 24-bit RGB here, so editing a
 * foreign role's colour drops its high byte (roleFromJSON/roleToJSON keep it).
 */
export function colorToHex(color: number): string | undefined {
  if (!Number.isFinite(color)) return undefined;
  const rgb = Math.trunc(color) & 0xffffff;
  if (rgb === 0) return undefined;
  return `#${rgb.toString(16).padStart(6, "0")}`;
}

/** `#RRGGBB` → the packed u32 the wire wants. Unparseable input is theme default (0). */
export function hexToColor(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  return m ? parseInt(m[1], 16) : 0;
}

/**
 * Where a reorder would land: reuses the existing `position` multiset in the
 * requested order (renumbering 1..N would claim position 1, which only the owner
 * may write). Peers can't be separated this way, so compare `rendered` against
 * the request BEFORE publishing. `current` sorted by {@link byDisplayOrder}.
 */
export function projectReorder(current: Role[], next: Role[]): { landing: Role[]; rendered: Role[] } {
  const positions = current.map((r) => r.position);
  const landing = next.map((role, i) => ({ ...role, position: positions[i] }));
  return { landing, rendered: [...landing].sort(byDisplayOrder) };
}

/**
 * Give every Role its own `position` in the requested order — the escape when
 * peers make a roster unreorderable via {@link projectReorder} (e.g. after a
 * partial reorder). Position-on-role is the spec's own mechanism (CORD-04 §3).
 *
 * `floor` = lowest position the actor may claim (rank + 1, or 1 for the owner).
 * Roles above it stay put and must lead `next`, else null. Numbering starts at
 * the movable roles' lowest position so repeated normalizing doesn't inflate.
 */
export function normalizeOrder(next: Role[], floor: number): Role[] | null {
  const fixed = next.filter((r) => r.position < floor);
  // Untouchable roles must already occupy the leading slots.
  const lead = next.slice(0, fixed.length);
  if (lead.some((r) => r.position >= floor)) return null;
  if ([...lead].sort(byDisplayOrder).some((r, i) => r.roleId !== lead[i].roleId)) return null;

  const movable = next.slice(fixed.length);
  if (movable.length === 0) return null; // nothing this actor may rewrite
  const base = Math.min(...movable.map((r) => r.position));
  return [...lead, ...movable.map((role, i) => ({ ...role, position: base + i }))];
}

export interface MemberGrant {
  /** Grantee pubkey, lowercase hex. */
  member: string;
  roleIds: string[];
  /**
   * Staff write key riding the Grant (CORD-04 §3): `epoch_be[8] ‖ control_root[32]`
   * NIP-44 under the granter↔member pairwise key, base64. Delivery, never
   * authority; adopted only if it derives to the held `control_pk`.
   */
  controlWrap?: string;
}

interface MemberGrantWire {
  member: string;
  role_ids: string[];
  control_wrap?: string;
}

/** Sanity bound on a carried `control_wrap` (a NIP-44 wrap of 40 bytes is ~130 chars). */
const MAX_CONTROL_WRAP_CHARS = 1024;

export function grantToJSON(grant: MemberGrant): string {
  const wire: MemberGrantWire = {
    member: grant.member,
    role_ids: grant.roleIds,
    ...(grant.controlWrap !== undefined ? { control_wrap: grant.controlWrap } : {}),
  };
  return JSON.stringify(wire);
}

/**
 * A Grant (CORD-04 §2), read as Vector's `GrantRead`: `member` required, `role_ids`
 * absent or an array of strings, `control_wrap` absent, null or a string, and no
 * field repeated. A wrap out of bounds is dropped, never carried.
 */
export function grantFromJSON(json: string): MemberGrant | undefined {
  const w = parseStrictObject(json);
  if (!w || typeof w.member !== "string" || !/^[0-9a-f]{64}$/i.test(w.member)) return undefined;
  if (w.role_ids !== undefined && (!Array.isArray(w.role_ids) || w.role_ids.some((r) => typeof r !== "string"))) return undefined;
  if (w.control_wrap !== undefined && w.control_wrap !== null && typeof w.control_wrap !== "string") return undefined;
  const roleIds = ((w.role_ids ?? []) as string[]).slice(0, MAX_ROLES_PER_MEMBER);
  const controlWrap =
    typeof w.control_wrap === "string" && w.control_wrap.length > 0 && w.control_wrap.length <= MAX_CONTROL_WRAP_CHARS
      ? w.control_wrap
      : undefined;
  return {
    member: w.member.toLowerCase(),
    roleIds,
    ...(controlWrap !== undefined ? { controlWrap } : {}),
  };
}

/** Who an overwrite applies to (CORD-04 §8). */
export type OverwriteTarget = { kind: "everyone" } | { kind: "role"; id: string } | { kind: "member"; id: string };

/** One overwrite in one Channel or Category (CORD-04 §8), its bits masked to {@link OVERWRITABLE}. */
export interface Overwrite {
  /** The Channel or Category id, lowercase hex. */
  scope: string;
  target: OverwriteTarget;
  allow: bigint;
  deny: bigint;
}

export interface CommunityRoles {
  roles: Role[];
  grants: MemberGrant[];
  /** What every member holds before any Role (CORD-04 §2); present once the Community is on the vsk-13 Roster. */
  everyone?: bigint;
  /** Channel and Category overwrites (CORD-04 §8), on the vsk-13 Roster. */
  overwrites?: Overwrite[];
  /** Channel → the Category whose overwrites it takes (CORD-04 §8). */
  syncs?: Record<string, string>;
  /** The Channels that stood before the switch (CORD-04 §2): the only ones an unmarked Channel edition still describes. */
  legacyChannels?: string[];
  /** Private Channel → its sealed `creator` (CORD-03 §2). */
  creators?: Record<string, string>;
}

/** Whether a roster is the vsk-13 one (CORD-04 §2): `@everyone` stands. */
export function onRankedRoles(roles: CommunityRoles | undefined): boolean {
  return roles?.everyone !== undefined;
}

export function emptyRoles(): CommunityRoles {
  return { roles: [], grants: [] };
}

/**
 * Each roster's Roles by id and by member. Rows and badges ask per author per render,
 * and a scan of a 600-member roster per ask was most of a phone's boot. A fold builds
 * its roster by pushing into it, so the index is checked against the arrays it was
 * built from, and built only once the roster is seen unchanged twice: a fold asking
 * while it builds scans, as it did.
 */
interface RosterIndex {
  grants: readonly MemberGrant[];
  grantCount: number;
  roles: readonly Role[];
  roleCount: number;
  byId?: Map<string, Role>;
  byMember?: Map<string, Role[]>;
}
const rosterIndexes = new WeakMap<CommunityRoles, RosterIndex>();

function rosterIndex(roles: CommunityRoles): RosterIndex | undefined {
  const held = rosterIndexes.get(roles);
  const current = held !== undefined && held.grants === roles.grants && held.grantCount === roles.grants.length
    && held.roles === roles.roles && held.roleCount === roles.roles.length;
  if (!current) {
    rosterIndexes.set(roles, { grants: roles.grants, grantCount: roles.grants.length, roles: roles.roles, roleCount: roles.roles.length });
    return undefined;
  }
  if (!held.byId) {
    const byId = new Map<string, Role>();
    for (const r of roles.roles) if (!byId.has(r.roleId)) byId.set(r.roleId, r);
    const byMember = new Map<string, Role[]>();
    for (const g of roles.grants) {
      let list = byMember.get(g.member);
      for (const rid of g.roleIds) {
        const r = byId.get(rid);
        if (!r) continue;
        if (!list) byMember.set(g.member, (list = []));
        list.push(r);
      }
    }
    held.byId = byId;
    held.byMember = byMember;
  }
  return held;
}

export function roleById(roles: CommunityRoles, roleId: string): Role | undefined {
  const index = rosterIndex(roles);
  if (index) return index.byId!.get(roleId);
  return roles.roles.find((r) => r.roleId === roleId);
}

export function rolesOf(roles: CommunityRoles, memberHex: string): Role[] {
  const index = rosterIndex(roles);
  if (index) return index.byMember!.get(memberHex)?.slice() ?? [];
  const out: Role[] = [];
  for (const g of roles.grants) {
    if (g.member !== memberHex) continue;
    for (const rid of g.roleIds) {
      const r = roles.roles.find((x) => x.roleId === rid);
      if (r) out.push(r);
    }
  }
  return out;
}

/** `@everyone` and every granted Role's bits (CORD-04 §3). */
export function effectivePermissions(roles: CommunityRoles, memberHex: string): bigint {
  return rolesOf(roles, memberHex).reduce((acc, r) => acc | r.permissions, roles.everyone ?? 0n);
}

/**
 * The bits a member holds through Roles positioned strictly above `bound`: the only
 * standing an action on something at `bound` may draw on (CORD-04 §3, downward
 * support). `@everyone` lends nothing.
 */
export function permissionsAbove(roles: CommunityRoles, memberHex: string, bound: number): bigint {
  return rolesOf(roles, memberHex).reduce((acc, r) => (r.position < bound ? acc | r.permissions : acc), 0n);
}

/**
 * A member's permissions in one Channel (CORD-04 §8), resolved Discord's way:
 * server bits, the `@everyone` overwrite, a Private Channel closed to `@everyone`,
 * the Roles' denies then allows, the sealed creator let in, the member's own
 * overwrite last, and nothing at all without VIEW_CHANNEL. The owner holds everything.
 */
export function channelPermissions(
  roles: CommunityRoles,
  ownerHex: string | undefined,
  memberHex: string,
  channelHex: string,
  isPrivate: boolean,
  heldRoleIds?: readonly string[],
): bigint {
  const p = channelBits(roles, ownerHex, memberHex, channelHex, isPrivate, heldRoleIds);
  return (p & Permissions.VIEW_CHANNEL) === 0n ? 0n : p;
}

/**
 * {@link channelPermissions} short of its last step: each bit as resolved, before a
 * missing VIEW_CHANNEL clears the rest. For showing what a rule resolves to bit by bit.
 */
export function channelBits(
  roles: CommunityRoles,
  ownerHex: string | undefined,
  memberHex: string,
  channelHex: string,
  isPrivate: boolean,
  heldRoleIds?: readonly string[],
): bigint {
  if (ownerHex === memberHex) return ALL_PERMISSIONS;
  const held = (heldRoleIds ?? rolesOf(roles, memberHex).map((r) => r.roleId))
    .map((id) => roleById(roles, id))
    .filter((r): r is Role => r !== undefined);
  let p = held.reduce((acc, r) => acc | r.permissions, roles.everyone ?? 0n);
  const channel = channelHex.toLowerCase();
  const created = (p & Permissions.MANAGE_CHANNELS) !== 0n && roles.creators?.[channel] === memberHex;
  const scope = roles.syncs?.[channel] ?? channel;
  const here = (roles.overwrites ?? []).filter((o) => o.scope === scope);
  const everyone = here.find((o) => o.target.kind === "everyone");
  if (everyone) p = (p & ~everyone.deny) | everyone.allow;
  if (isPrivate) p &= ~Permissions.VIEW_CHANNEL;
  let deny = 0n;
  let allow = 0n;
  for (const o of here) {
    if (o.target.kind === "role" && held.some((r) => r.roleId === (o.target as { id: string }).id)) {
      deny |= o.deny;
      allow |= o.allow;
    }
  }
  p = (p & ~deny) | allow;
  if (created) p |= Permissions.VIEW_CHANNEL;
  const mine = here.find((o) => o.target.kind === "member" && o.target.id === memberHex);
  if (mine) p = (p & ~mine.deny) | mine.allow;
  return p & ALL_PERMISSIONS;
}

/**
 * Whether `@everyone`, resolved up to the View Channel step, may post in a Channel: one
 * where it can't is restricted (CORD-03 §1). A legacy Roster restricts nothing.
 */
export function everyoneSends(roles: CommunityRoles, channelHex: string): boolean {
  const p = everyoneIn(roles, channelHex);
  return p === undefined || (p & Permissions.SEND_MESSAGES) !== 0n;
}

/**
 * Whether a restricted Channel is also Locked (CORD-03 §1): `@everyone`, resolved as
 * {@link everyoneSends} does, can't post, react or join calls there. Never on a legacy Roster.
 */
export function everyoneLocked(roles: CommunityRoles, channelHex: string): boolean {
  const p = everyoneIn(roles, channelHex);
  return p !== undefined && (p & (Permissions.SEND_MESSAGES | Permissions.ADD_REACTIONS | Permissions.CONNECT)) === 0n;
}

/**
 * Whether `@everyone`, resolved the same way, reads a Channel's history: its earlier
 * planes are then every member's (CORD-03 §2). A legacy Roster reads it.
 */
export function everyoneReadsHistory(roles: CommunityRoles, channelHex: string): boolean {
  const p = everyoneIn(roles, channelHex);
  return p === undefined || (p & Permissions.READ_MESSAGE_HISTORY) !== 0n;
}

/** `@everyone`'s bits in a Channel with only its own overwrite applied (its Category's when synced); undefined on a legacy Roster. */
function everyoneIn(roles: CommunityRoles, channelHex: string): bigint | undefined {
  if (roles.everyone === undefined) return undefined;
  const channel = channelHex.toLowerCase();
  const scope = roles.syncs?.[channel] ?? channel;
  const row = (roles.overwrites ?? []).find((o) => o.scope === scope && o.target.kind === "everyone");
  return row ? (roles.everyone & ~row.deny) | row.allow : roles.everyone;
}

/**
 * May `actorHex` set `targetHex`'s Nickname (CORD-04 §10)? Their own takes
 * CHANGE_NICKNAME (`@everyone`'s counted, a legacy Roster restricting nobody);
 * anyone else's MANAGE_NICKNAMES and a strict outrank.
 */
export function mayName(roles: CommunityRoles, actorHex: string, ownerHex: string | undefined, targetHex: string): boolean {
  if (actorHex !== targetHex) return canActOnMember(roles, actorHex, ownerHex, targetHex, Permissions.MANAGE_NICKNAMES);
  return ownerHex === actorHex || roles.everyone === undefined || hasPermission(roles, actorHex, Permissions.CHANGE_NICKNAME);
}

/**
 * Effective permissions for an action in one channel: server roles plus that
 * channel's roles. Narrows only what THIS client offers, never what it honors
 * (the fold is scope-agnostic, CORD-04 §3).
 */
export function effectivePermissionsIn(roles: CommunityRoles, memberHex: string, channelIdHex: string): bigint {
  return rolesOf(roles, memberHex).reduce(
    (acc, r) => (r.scope.kind === "server" || r.scope.channelId === channelIdHex ? acc | r.permissions : acc),
    0n,
  );
}

/** {@link isAuthorized}, judged against one channel per {@link effectivePermissionsIn}. */
export function isAuthorizedIn(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  channelIdHex: string,
  permission: bigint,
): boolean {
  if (ownerHex === actorHex) return true;
  return permsContain(effectivePermissionsIn(roles, actorHex, channelIdHex), permission);
}

export function hasPermission(roles: CommunityRoles, memberHex: string, bits: bigint): boolean {
  return permsContain(effectivePermissions(roles, memberHex), bits);
}

/**
 * Whether a member is STAFF (CORD-04 §3): the owner, or any holder of a
 * Control-writing bit ({@link STAFF_MASK}) — the set entitled to the
 * `control_root` (CORD-02 §2).
 */
export function isStaff(roles: CommunityRoles, memberHex: string, ownerHex: string | undefined): boolean {
  if (memberHex === ownerHex) return true;
  return (effectivePermissions(roles, memberHex) & STAFF_MASK) !== 0n;
}

/** Whether a grant's roles make its member staff — triggers delivering `control_root` in the Grant. */
export function rolesMakeStaff(roles: CommunityRoles, roleIds: string[]): boolean {
  return roleIds.some((rid) => {
    const r = roleById(roles, rid);
    return r !== undefined && (r.permissions & STAFF_MASK) !== 0n;
  });
}

/** A member's rank: the lowest position among their Roles; undefined if roleless. */
export function highestPosition(roles: CommunityRoles, memberHex: string): number | undefined {
  const positions = rolesOf(roles, memberHex).map((r) => r.position);
  return positions.length ? Math.min(...positions) : undefined;
}

export function isAdmin(roles: CommunityRoles, memberHex: string): boolean {
  return rolesOf(roles, memberHex).some((r) => isManagement(r.permissions));
}

/**
 * The member's display tier for the shared member list: "admin" if they can
 * shape the roster itself (MANAGE_ROLES), "moderator" for any other management
 * bits (kick/ban/messages/channels/…), undefined for a roleless member.
 */
export function badgeOf(roles: CommunityRoles, memberHex: string): "admin" | "moderator" | undefined {
  const perms = effectivePermissions(roles, memberHex);
  if (permsContain(perms, Permissions.MANAGE_ROLES)) return "admin";
  if (isManagement(perms)) return "moderator";
  return undefined;
}

/**
 * The held Role that earns {@link badgeOf}'s tier, highest first: the one carrying
 * MANAGE_ROLES for "admin", any management bit for "moderator". Undefined when the
 * tier comes from `@everyone` alone, or the member has none.
 */
export function staffRoleOf(roles: CommunityRoles, memberHex: string): Role | undefined {
  const tier = badgeOf(roles, memberHex);
  if (!tier) return undefined;
  const earns = (r: Role) =>
    tier === "admin" ? permsContain(r.permissions, Permissions.MANAGE_ROLES) : isManagement(r.permissions);
  return rolesOf(roles, memberHex).filter(earns).sort(byDisplayOrder)[0];
}

/** Owner is supreme; otherwise the actor must hold `permission`. */
export function isAuthorized(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  permission: bigint,
): boolean {
  if (ownerHex === actorHex) return true;
  return hasPermission(roles, actorHex, permission);
}

/**
 * The position a new Role signed by `actorHex` may claim, or `undefined` if none
 * (CORD-04 §3: never at or above the signer). Owner mints at 1. Roleless or
 * unfolded roster → `undefined`, never rank 0: that would mint an edition every
 * verifier silently drops.
 */
export function mintablePosition(
  roles: CommunityRoles | undefined,
  actorHex: string,
  ownerHex: string | undefined,
): number | undefined {
  // Owner supremacy comes from the community_id, so it holds before the roster loads.
  if (ownerHex === actorHex) return 1;
  if (!roles) return undefined;
  const rank = highestPosition(roles, actorHex);
  return rank === undefined ? undefined : rank + 1;
}

/**
 * Position for a Role conferring READ ACCESS only: one below the lowest Role
 * (or the signer's floor, if deeper). Minting it at the signer's ceiling like
 * {@link mintablePosition} would promote grantees to the signer's rank, locking
 * out Admins. Bottom peers are fine. `undefined` if the signer may mint none.
 */
export function accessRolePosition(
  roles: CommunityRoles | undefined,
  actorHex: string,
  ownerHex: string | undefined,
): number | undefined {
  const ceiling = mintablePosition(roles, actorHex, ownerHex);
  if (ceiling === undefined) return undefined;
  const lowest = (roles?.roles ?? []).reduce((acc, r) => Math.max(acc, r.position), 0);
  return Math.max(ceiling, lowest + 1);
}

/** Does the actor STRICTLY outrank `targetPosition`? Owner outranks everything. */
export function outranks(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  targetPosition: number,
): boolean {
  if (ownerHex === actorHex) return true;
  const p = highestPosition(roles, actorHex);
  return p !== undefined && p < targetPosition;
}

/**
 * Why verifiers would drop this Grant, or `undefined` if publishable (CORD-04
 * §2/§3): the signer must strictly outrank the member and every Role granted;
 * owner grants always pass. Check BEFORE publishing — failures are silent.
 */
export function grantRefusal(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  memberHex: string,
  roleIds: string[],
): string | undefined {
  if (actorHex === ownerHex) return undefined;
  if (!canActOnMember(roles, actorHex, ownerHex, memberHex, Permissions.MANAGE_ROLES)) {
    return t({ id: "concordRoles.grantRefusal.member", defaultMessage: "You don't outrank this member." });
  }
  for (const id of roleIds) {
    const r = roleById(roles, id);
    if (!r) return t({ id: "concordRoles.grantRefusal.unknownRole", defaultMessage: "That role isn't in the synced roster yet." });
    if (!canActOnPosition(roles, actorHex, ownerHex, r.position, Permissions.MANAGE_ROLES)) {
      return t({ id: "concordRoles.grantRefusal.role", defaultMessage: "You don't outrank the \"{role}\" role." }, { role: r.name });
    }
  }
  return undefined;
}

/**
 * Does `actorHex` strictly outrank member `memberHex`? Owner outranks all; a
 * roleless member is last. The target-side half only (e.g. CORD-06 rekey
 * authority, where the bit is checked separately).
 */
export function outranksMember(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  memberHex: string,
): boolean {
  if (actorHex === ownerHex) return true;
  if (memberHex === ownerHex) return false;
  const target = highestPosition(roles, memberHex) ?? BENEATH_EVERY_ROLE;
  return outranks(roles, actorHex, ownerHex, target);
}

/** May `actorHex` perform an action requiring `permission` against a target at `targetPosition`? */
export function canActOnPosition(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  targetPosition: number,
  permission: bigint,
): boolean {
  if (ownerHex === actorHex) return true;
  return hasPermission(roles, actorHex, permission) && outranks(roles, actorHex, ownerHex, targetPosition);
}

/**
 * Generalized member-targeting authority (ban/kick/hide/grant): the actor must
 * hold the bit AND strictly outrank the target (equal cannot act on equal).
 * The owner is never a valid target.
 */
export function canActOnMember(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  targetHex: string,
  permission: bigint,
): boolean {
  if (ownerHex === targetHex) return false;
  const targetPosition = highestPosition(roles, targetHex) ?? BENEATH_EVERY_ROLE;
  return canActOnPosition(roles, actorHex, ownerHex, targetPosition, permission);
}

export type StockTier = "admin" | "moderator";

/** The stock Roles' names: what finds them, so never translated. */
export const STOCK_TIER_NAMES: Record<StockTier, string> = { admin: "Admin", moderator: "Moderator" };

export function isStockRole(role: Role): boolean {
  return role.scope.kind === "server" && (role.name === STOCK_TIER_NAMES.admin || role.name === STOCK_TIER_NAMES.moderator);
}

/** The member's STOCK tier, by the stock role names (never permission-bit inference, unlike {@link badgeOf}). */
export function stockTierOf(roles: CommunityRoles, memberHex: string): StockTier | undefined {
  const held = new Set(roles.grants.find((g) => g.member === memberHex)?.roleIds ?? []);
  const has = (name: string) => roles.roles.some((r) => r.name === name && r.scope.kind === "server" && held.has(r.roleId));
  return has(STOCK_TIER_NAMES.admin) ? "admin" : has(STOCK_TIER_NAMES.moderator) ? "moderator" : undefined;
}

/** The highest-ranked Role standing for a stock tier, if one exists. */
export function stockRoleOf(roles: CommunityRoles, tier: StockTier): Role | undefined {
  return roles.roles.filter((r) => r.name === STOCK_TIER_NAMES[tier] && r.scope.kind === "server").sort(byDisplayOrder)[0];
}

/** Every bit a ranked Role can carry: a ranked Admin's, so it manages channel access too. */
export const RANKED_ADMIN_ALL = PERMISSION_LABELS.reduce((acc, p) => acc | p.bit, 0n);

/** A ranked Moderator: the stock moderation bits, plus keeping order in calls and timeouts. */
export const RANKED_MODERATOR_ALL =
  MODERATOR_ALL | Permissions.MUTE_MEMBERS | Permissions.DEAFEN_MEMBERS | Permissions.MOVE_MEMBERS | Permissions.MODERATE_MEMBERS;

/** The fields a stock tier's Role is minted with on the vsk-13 Roster; holders listed apart. */
export function rankedTierTemplate(tier: StockTier): { name: string; color: number; permissions: bigint; display: boolean; mentionable: boolean } {
  return {
    name: STOCK_TIER_NAMES[tier],
    color: 0,
    permissions: tier === "admin" ? RANKED_ADMIN_ALL : RANKED_MODERATOR_ALL,
    display: true,
    mentionable: false,
  };
}

/**
 * The position a stock tier's Role is minted at on the vsk-13 Roster: just beneath
 * the actor's own top Role (the very top for the owner), and a Moderator beneath
 * any Admin as well, so Admins outrank it.
 */
export function stockTierPosition(roles: CommunityRoles, actorHex: string, ownerHex: string | undefined, tier: StockTier): number {
  const own = actorHex === ownerHex ? 0 : highestPosition(roles, actorHex) ?? BENEATH_EVERY_ROLE;
  const admin = tier === "moderator" ? stockRoleOf(roles, "admin") : undefined;
  return Math.max(own, admin?.position ?? 0) + 1;
}

/**
 * The stock-tier changes `actorHex` may make to a member, in menu order; `null`
 * is "remove". Mirrors `setTier`'s pre-checks so no offered move is refused.
 */
export function tierMoves(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  memberHex: string,
): Array<StockTier | null> {
  if (onRankedRoles(roles)) return rankedTierMoves(roles, actorHex, ownerHex, memberHex);
  if (!canActOnMember(roles, actorHex, ownerHex, memberHex, Permissions.MANAGE_ROLES)) return [];
  const current = stockTierOf(roles, memberHex);
  const may = (position: number) => canActOnPosition(roles, actorHex, ownerHex, position, Permissions.MANAGE_ROLES);
  const out: Array<StockTier | null> = [];
  if (current !== "admin" && may(adminRole("").position)) out.push("admin");
  if (current !== "moderator" && may(moderatorRole("").position)) out.push("moderator");
  if (current) out.push(null);
  return out;
}

/**
 * {@link tierMoves} on the vsk-13 Roster, judged as `planStockTier` judges them:
 * Manage Roles held from Roles strictly above the member and the tier's Role, and
 * to mint that Role, every bit of its template too (CORD-04 §3).
 */
function rankedTierMoves(roles: CommunityRoles, actorHex: string, ownerHex: string | undefined, memberHex: string): Array<StockTier | null> {
  if (memberHex === ownerHex || memberHex === actorHex) return [];
  const isOwner = actorHex === ownerHex;
  const reaches = (position: number, bits = 0n) => isOwner || permsContain(permissionsAbove(roles, actorHex, position), Permissions.MANAGE_ROLES | bits);
  if (!reaches(highestPosition(roles, memberHex) ?? BENEATH_EVERY_ROLE)) return [];
  const may = (tier: StockTier) => {
    const existing = stockRoleOf(roles, tier);
    if (existing) return reaches(existing.position);
    return roles.roles.length < MAX_ROLES_PER_COMMUNITY && reaches(stockTierPosition(roles, actorHex, ownerHex, tier), rankedTierTemplate(tier).permissions);
  };
  const current = stockTierOf(roles, memberHex);
  const out: Array<StockTier | null> = [];
  if (current !== "admin" && may("admin")) out.push("admin");
  if (current !== "moderator" && may("moderator")) out.push("moderator");
  if (current) out.push(null);
  return out;
}

/** The Roles `actorHex` may hand to several members at once: every one beneath them but the stock tiers, which move one member at a time. */
export function bulkGrantableRoles(roles: CommunityRoles, actorHex: string, ownerHex: string | undefined): Role[] {
  return roles.roles
    .filter((r) => !isStockRole(r) && canActOnPosition(roles, actorHex, ownerHex, r.position, Permissions.MANAGE_ROLES))
    .sort(byDisplayOrder);
}

/**
 * Splits a selection for granting `roleIds` to each member: who gets a Grant,
 * who already holds every one, and who is skipped (not outranked, or past
 * {@link MAX_ROLES_PER_MEMBER} with the new ones).
 */
export function planBulkGrant(
  roles: CommunityRoles,
  actorHex: string,
  ownerHex: string | undefined,
  members: readonly string[],
  roleIds: readonly string[],
): { targets: string[]; holding: string[]; skipped: string[] } {
  const targets: string[] = [];
  const holding: string[] = [];
  const skipped: string[] = [];
  for (const member of members) {
    const held = roles.grants.find((g) => g.member === member)?.roleIds ?? [];
    const added = roleIds.filter((id) => !held.includes(id));
    if (added.length === 0) holding.push(member);
    else if (!canActOnMember(roles, actorHex, ownerHex, member, Permissions.MANAGE_ROLES)) skipped.push(member);
    else if (held.length + added.length > MAX_ROLES_PER_MEMBER) skipped.push(member);
    else targets.push(member);
  }
  return { targets, holding, skipped };
}
