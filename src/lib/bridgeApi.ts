/**
 * Client for the Discord bridge portal's JSON API (`armada-discord-bridge`),
 * driven from the import wizard so founding events are signed by the user's
 * existing signer.
 *
 * Auth is a bearer token, not the portal cookie: an `httpOnly; SameSite=Lax`
 * cookie isn't sent cross-origin and Safari ITP blocks third-party cookies.
 * No ambient authority either. Stored in `sessionStorage` (dies with the tab).
 */

import { decrypt as nip44Decrypt } from "nostr-tools/nip44";
import { getEventHash } from "nostr-tools/pure";

import { bytesToHex, communityIdOf, editionBinding, guestbookGroupKey, hexToBytes } from "@/concord/lib/derive";
import { parseEdition, type ParsedEdition } from "@/concord/lib/edition";
import { KIND_CONTROL, KIND_JOIN_LEAVE, KIND_SEAL_ENCRYPTED, KIND_SEAL_PLAINTEXT, VSK_GRANT, VSK_INVITE_REGISTRY, VSK_METADATA } from "@/concord/lib/kinds";
import { VSK_RANKED_ROLE } from "@/concord/lib/roster";
import { t } from "@/i18n";
import { isDesktop, showDesktopWindow } from "@/lib/desktop";
import { bridgePortalUrl, isNativeRuntime } from "@/lib/platform";

const TOKEN_KEY = "armada:bridge-portal-token";

/** postMessage type the portal's popup callback sends back to us. */
export const BRIDGE_SESSION_MESSAGE = "armada-bridge-session";

export class BridgeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BridgeApiError";
  }
}

export function bridgeToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setBridgeToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Private-mode failures: the session just won't survive a reload.
  }
}

/** One JSON call against the portal; throws {@link BridgeApiError} with the portal's human-readable `error`. */
export async function bridgeApi<T>(path: string, init?: RequestInit): Promise<T> {
  const base = bridgePortalUrl("/");
  if (!base) throw new BridgeApiError(t({ id: "bridgeApi.notConfigured", defaultMessage: "This build has no Discord bridge portal configured." }), 0);

  const token = bridgeToken();
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init?.headers,
      },
    });
  } catch {
    throw new BridgeApiError(t({ id: "bridgeApi.unreachable", defaultMessage: "Couldn't reach the bridge portal. Check your connection." }), 0);
  }

  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    // A dead/rejected token should not strand the wizard on a broken session.
    if (res.status === 401) setBridgeToken(null);
    throw new BridgeApiError(body.error ?? `${res.status} ${res.statusText}`, res.status);
  }
  return body;
}

// Wire types (mirror packages/portal/web/src/api.ts).

export interface BridgeMe {
  user: { id: string; username: string; avatarUrl?: string } | null;
  guilds?: Array<{ id: string; name: string; icon?: string }>;
  devLogin: boolean;
  discordConfigured: boolean;
}

export interface ImportChannel {
  discordId: string;
  name: string;
  category?: string;
  kind?: "voice";
  /** Gated on Discord, so it imports as a CORD-03 Private Channel. */
  private?: boolean;
  bridgeable: boolean;
  bridge: boolean;
  selected: boolean;
  history: boolean;
  historyImported?: number;
  historyDoneAt?: number;
  publishedAt?: number;
  bridgeId?: string;
}

export interface ImportPlanView {
  guild: { id: string; name: string; description?: string; iconUrl?: string };
  communityName: string;
  memberCount?: number;
  historyAllowed: boolean;
  emojis: Array<{ id: string; name: string }>;
  channels: ImportChannel[];
  roles: Array<{ discordId: string; name: string; dropped: string[]; publishedAt?: number }>;
  skipped: Array<{ kind: string; name: string; reason: string }>;
  checkpoints?: { communityIdHex?: string; ownerPkHex?: string; emojiPackAddress?: string };
}

/** An unsigned founding event the owner signs in-browser (NIP-07 shape). */
export interface OwnerSignTemplate {
  purpose: string;
  template: { kind: number; content: string; tags: string[][]; created_at: number };
}

/**
 * One of the server's emoji packs, to save as the owner's private pack
 * (lib/emojiPackEvent.ts): their signer NIP-44s `privateTags` to them into
 * `content` and signs `template`, whose only open tag is a random `d`.
 */
export interface PrivatePackTemplate {
  template: { kind: number; content: string; tags: string[][]; created_at: number };
  privateTags: string[][];
}

/** The `d` the portal gives a private pack: random, as all of it shows. */
const PRIVATE_PACK_D = /^pack-[0-9a-f]{12}$/;
/** NIP-30: a shortcode is letters, digits and underscores. */
const SHORTCODE = /^[A-Za-z0-9_]{1,64}$/;
const MAX_PACK_EMOJI = 500;

/**
 * What of a portal's pack the owner's client publishes, or null when it is not
 * the private pack it claims to be: the event is built here, so the portal
 * chooses only the random `d` and the tags that go inside the encryption, and
 * those are only a pack's own (title, name, cover, `https` emoji).
 */
export function readPrivatePackTemplate(pack: PrivatePackTemplate): { identifier: string; privateTags: string[][] } | null {
  const { template, privateTags } = pack;
  if (template?.kind !== 30030 || !Array.isArray(template.tags) || template.tags.length !== 1) return null;
  const [name, identifier, ...rest] = template.tags[0] ?? [];
  if (name !== "d" || rest.length > 0 || typeof identifier !== "string" || !PRIVATE_PACK_D.test(identifier)) return null;
  if (!Array.isArray(privateTags)) return null;
  const https = (v: unknown) => typeof v === "string" && v.length <= 2048 && v.startsWith("https://") && URL.canParse(v);
  let emoji = 0;
  for (const tag of privateTags) {
    if (!Array.isArray(tag) || !tag.every((v) => typeof v === "string")) return null;
    const [kind, a, b] = tag;
    const ok =
      kind === "emoji" ? tag.length === 3 && SHORTCODE.test(a) && https(b) && ++emoji <= MAX_PACK_EMOJI
      : kind === "title" || kind === "name" ? tag.length === 2 && a.length <= 256
      : kind === "image" || kind === "picture" ? tag.length === 2 && https(a)
      : false;
    if (!ok) return null;
  }
  return emoji > 0 ? { identifier, privateTags: privateTags.map((t) => [...t]) } : null;
}

/** The owner's founding control editions an import has them sign, by subkind (CORD-04 §1). */
const FOUNDING_EDITIONS = [VSK_METADATA, VSK_RANKED_ROLE, VSK_RANKED_ROLE, VSK_GRANT, VSK_INVITE_REGISTRY].sort().join();
const HEX64 = /^[0-9a-f]{64}$/;

type SignTemplate = OwnerSignTemplate["template"];

/**
 * What an import's owner signs, rebuilt from what was checked, or null when the portal
 * asked for anything else. Before any of it reaches their signer:
 *   - a plaintext seal for each founding control edition, each the owner's own first
 *     edition of its entity, all bound to the Community whose id commits to
 *     `ownerSalt`, which this client chose, so the Community is a new one (CORD-04 §1);
 *   - one encrypted seal that opens, under that Community's Guestbook key, to the
 *     owner's own Join (CORD-02 §5).
 * The portal composes them, so any other event, author, Community, version or rumor
 * would be signed as the owner.
 */
export function readOwnerSignTemplates(
  templates: readonly OwnerSignTemplate[],
  owner: string,
  minted: { ownerSalt: string; communityRoot: unknown },
): SignTemplate[] | null {
  if (!Array.isArray(templates) || templates.length !== FOUNDING_EDITIONS.split(",").length + 1) return null;
  const { ownerSalt, communityRoot } = minted;
  if (!HEX64.test(owner) || !HEX64.test(ownerSalt) || typeof communityRoot !== "string" || !HEX64.test(communityRoot)) return null;
  const communityId = communityIdOf(hexToBytes(owner), hexToBytes(ownerSalt));
  const binding = bytesToHex(editionBinding(communityId));
  const guestbook = guestbookGroupKey(hexToBytes(communityRoot), communityId, 0);
  const subkinds: string[] = [];
  let joins = 0;
  const out: SignTemplate[] = [];
  for (const entry of templates) {
    const template = (entry as Partial<OwnerSignTemplate> | null)?.template;
    if (!template || !Array.isArray(template.tags) || template.tags.length > 0) return null;
    if (typeof template.content !== "string" || !Number.isSafeInteger(template.created_at)) return null;
    if (template.kind === KIND_SEAL_ENCRYPTED) {
      if (++joins > 1 || !isOwnJoin(template.content, owner, guestbook.convKey)) return null;
    } else {
      if (template.kind !== KIND_SEAL_PLAINTEXT) return null;
      const edition = ownerFirstEdition(template.content, owner);
      if (!edition?.binding || bytesToHex(edition.binding) !== binding) return null;
      if (edition.vsk === VSK_METADATA && bytesToHex(edition.entityId) !== bytesToHex(communityId)) return null;
      subkinds.push(edition.vsk);
    }
    // Only what was checked reaches the signer.
    out.push({ kind: template.kind, content: template.content, tags: [], created_at: template.created_at });
  }
  return joins === 1 && subkinds.sort().join() === FOUNDING_EDITIONS ? out : null;
}

/** Whether an encrypted seal's content opens, under `convKey`, to `owner`'s own Join and nothing else. */
function isOwnJoin(content: string, owner: string, convKey: Uint8Array): boolean {
  let rumor: unknown;
  try {
    rumor = JSON.parse(nip44Decrypt(content, convKey));
  } catch {
    return false;
  }
  return (
    isRumorShape(rumor) &&
    rumor.pubkey === owner &&
    rumor.kind === KIND_JOIN_LEAVE &&
    rumor.content === "join" &&
    // Exactly what a Join carries, and what readers take as its `ms` (CORD-02 §5).
    rumor.tags.length === 1 &&
    rumor.tags[0].length === 2 &&
    rumor.tags[0][0] === "ms" &&
    /^(0|[1-9][0-9]{0,2})$/.test(rumor.tags[0][1]) &&
    getEventHash(rumor) === rumor.id
  );
}

/** A plaintext seal's rumor, when it is `owner`'s own first edition of an entity. */
function ownerFirstEdition(content: string, owner: string): ParsedEdition | undefined {
  let rumor: unknown;
  try {
    rumor = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!isRumorShape(rumor) || rumor.pubkey !== owner || rumor.kind !== KIND_CONTROL || getEventHash(rumor) !== rumor.id) return undefined;
  try {
    const edition = parseEdition({
      rumorId: rumor.id,
      author: rumor.pubkey,
      kind: rumor.kind,
      content: rumor.content,
      tags: rumor.tags,
      ms: rumor.created_at * 1000,
      createdAt: rumor.created_at,
      sealKind: KIND_SEAL_PLAINTEXT,
    });
    return edition.version === 1n && !edition.prevHash && !edition.authority ? edition : undefined;
  } catch {
    return undefined;
  }
}

function isRumorShape(v: unknown): v is { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string } {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" && HEX64.test(r.id) &&
    typeof r.pubkey === "string" && HEX64.test(r.pubkey) &&
    Number.isSafeInteger(r.created_at) && Number.isSafeInteger(r.kind) &&
    typeof r.content === "string" &&
    Array.isArray(r.tags) && r.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === "string"))
  );
}

export type ImportState =
  | "previewed"
  | "awaiting_sigs"
  | "minting"
  | "publishing"
  | "wiring"
  | "history"
  | "done"
  | "failed";

export interface ImportStatus {
  importId: string;
  status: ImportState;
  statusDetail?: string | null;
  plan: ImportPlanView;
  communityId?: string | null;
  inviteUrl?: string;
}

/** `POST /api/imports`: either the bot is missing, or we have a plan. */
export type PreviewResult =
  | { present: false; installUrl: string }
  | { present: true; importId: string; plan: ImportPlanView; defaultRelays: string[] };

export const getBridgeMe = () => bridgeApi<BridgeMe>("/api/me");

export const previewImport = (guildId: string) =>
  bridgeApi<PreviewResult>("/api/imports", { method: "POST", body: JSON.stringify({ guildId }) });

export const getImportStatus = (importId: string) =>
  bridgeApi<ImportStatus>(`/api/imports/${importId}`);

export const prepareImport = (
  importId: string,
  body: {
    ownerNpub: string;
    relays?: string[];
    channels: Array<{ discordId: string; selected: boolean; bridge: boolean; history: boolean }>;
    /** 64-hex, chosen here: the community id commits to it (see `readOwnerSignTemplates`). */
    ownerSalt: string;
  },
) =>
  bridgeApi<{ ownerPk: string; templates: OwnerSignTemplate[]; emojiPacks?: PrivatePackTemplate[]; communityRoot?: string }>(`/api/imports/${importId}/prepare`, {
    method: "POST",
    body: JSON.stringify(body),
  });

// The emoji packs are not handed over: the owner's client publishes them to the
// owner's own relays, where the portal would put an owner-signed event on the
// community's relays beside its import and tie the two together.
export const confirmImport = (importId: string, signedEvents: unknown[]) =>
  bridgeApi<{ ok: true }>(`/api/imports/${importId}/confirm`, {
    method: "POST",
    body: JSON.stringify({ signedEvents }),
  });

export const retryImport = (importId: string) =>
  bridgeApi<{ ok: true }>(`/api/imports/${importId}/retry`, { method: "POST" });

export const rerunImportHistory = (importId: string) =>
  bridgeApi<{ ok: true }>(`/api/imports/${importId}/rerun-history`, { method: "POST" });

/** An import whose owner still owes the signed community details its invites are verified by (CORD-05 §1). */
export interface AnchorOwed {
  importId: string;
  communityName: string;
  communityId?: string;
}

export const getAnchorsOwed = () => bridgeApi<{ imports: AnchorOwed[] }>("/api/imports/anchors-owed");

/** The owner's metadata edition to sign, or `anchored` once nothing is owed. */
export const getAnchorTemplate = (importId: string) =>
  bridgeApi<{ template?: OwnerSignTemplate["template"]; anchored?: boolean }>(`/api/imports/${importId}/anchor`, {
    method: "POST",
    body: JSON.stringify({}),
  });

export const deliverAnchor = (importId: string, signed: unknown) =>
  bridgeApi<{ anchored: true }>(`/api/imports/${importId}/anchor`, {
    method: "POST",
    body: JSON.stringify({ signed }),
  });

/** The portal hands out a sign-in's token for this long. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/**
 * Sign in to the portal with Discord, in a popup or, from the apps, in the system browser. We ask
 * for the token with a nonce whose start is the `code` the portal's page shows too; a popup's page
 * also posts it. Discord's COOP can make an open popup read as `closed`, so that ends nothing:
 * `signal` does (with an `AbortError`), a login cancelled on Discord, and the time limit.
 */
export async function connectDiscord({
  signal,
  onCode,
  pollMs = 2_000,
  timeoutMs = SIGN_IN_TIMEOUT_MS,
}: { signal?: AbortSignal; onCode?: (code: string) => void; pollMs?: number; timeoutMs?: number } = {}): Promise<void> {
  const base = bridgePortalUrl("/");
  if (!base) throw new BridgeApiError(t({ id: "bridgeApi.notConfigured", defaultMessage: "This build has no Discord bridge portal configured." }), 0);

  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const url = `${base}/api/auth/discord?mode=popup&origin=${encodeURIComponent(window.location.origin)}&nonce=${nonce}`;
  let popup: Window | null = null;
  if (isNativeRuntime() || isDesktop()) {
    // The shell hands it to the browser, so there is no window to hold.
    window.open(url, "_blank", "noopener,noreferrer");
  } else {
    popup = window.open(url, "armada-bridge-discord", "width=520,height=780,menubar=no,toolbar=no");
    if (!popup) {
      throw new BridgeApiError(t({ id: "bridgeApi.popupBlocked", defaultMessage: "Your browser blocked the Discord sign-in window. Allow popups and try again." }), 0);
    }
  }
  onCode?.(nonce.slice(0, 4).toUpperCase());

  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    const end = (settle: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
      popup?.close();
      settle();
    };
    const fail = (message: string) => end(() => reject(new BridgeApiError(message, 0)));
    const accept = (token: string) =>
      end(() => {
        setBridgeToken(token);
        // Confirmed in the browser just now, which is in front of the desktop app.
        showDesktopWindow();
        resolve();
      });

    const onAbort = () => end(() => reject(new DOMException("Sign-in cancelled", "AbortError")));
    signal?.addEventListener("abort", onAbort);

    const onMessage = (event: MessageEvent) => {
      // Any page can postMessage at us.
      if (event.origin !== new URL(base).origin) return;
      const data = event.data as { type?: string; token?: string } | null;
      if (!data || data.type !== BRIDGE_SESSION_MESSAGE) return;
      if (typeof data.token !== "string" || !data.token) return;
      accept(data.token);
    };
    window.addEventListener("message", onMessage);

    const claim = async () => {
      try {
        const res = await bridgeApi<{ token?: string; declined?: boolean }>("/api/auth/claim", {
          method: "POST",
          body: JSON.stringify({ nonce }),
          signal: AbortSignal.timeout(10_000),
        });
        if (typeof res.token === "string" && res.token) accept(res.token);
        else if (res.declined) fail(t({ id: "bridgeApi.signInCancelled", defaultMessage: "Discord sign-in was cancelled." }));
      } catch {
        // Not reachable for now; keep asking.
      }
      // Judged after asking: a phone may not have let the app run until now.
      if (Date.now() >= deadline) fail(t({ id: "bridgeApi.signInTimedOut", defaultMessage: "Discord sign-in timed out." }));
      if (!over) timer = setTimeout(() => void claim(), pollMs);
    };
    timer = setTimeout(() => void claim(), pollMs);
  });
}
