import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import { ArmadaNotification, type NativeConfigurePayload } from "@/lib/nativeNotifications";

export type NativeNotificationEnablement = "unknown" | "enabled" | "disabled";

export type NativeNotificationConfigAction = "preserve" | "configure" | "disable";

/**
 * Whether a render may replace Android's durable notification config. Partial
 * snapshots are safe (native merges unready planes with last-good data); an
 * authoritative empty view may disable, a partial empty one never may.
 */
export function nativeNotificationConfigAction({
  loggedOut,
  enablement,
  allReady,
  nothingToWatch,
  persistedConfigEnabled,
}: {
  loggedOut: boolean;
  enablement: NativeNotificationEnablement;
  allReady: boolean;
  nothingToWatch: boolean;
  persistedConfigEnabled: boolean | undefined;
}): NativeNotificationConfigAction {
  if (enablement === "unknown") return "preserve";
  if (loggedOut || enablement === "disabled") return "disable";
  if (allReady) return nothingToWatch ? "disable" : "configure";
  if (nothingToWatch && persistedConfigEnabled !== true) return "preserve";
  return "configure";
}

/**
 * The Android notification config is sent in PLANES: each a group of keys the
 * plugin stores and merges together (`ArmadaNotificationPlugin.configure`). After
 * the first full send, a configure carries only the planes whose content changed,
 * against the revision the plugin last confirmed; the plugin leaves every other
 * key as stored, and answers `stale` (and changes nothing) when its revision moved
 * on without us, which is answered with a full send.
 *
 * Readiness flags and the policy a merge resolves by ride in the planes they
 * govern, so a flag flip resends exactly the plane it changes the meaning of.
 */
export const CONFIG_PLANES = {
  group: ["groupPlaneReady", "relayUrls", "groupIds", "groupSubs", "mentionOnlyGroupIds"],
  dmRelays: ["dmRelayPlaneReady", "dmRelays"],
  dmRoster: ["dmRosterPlaneReady", "dmFollows", "dmKnownPeers", "dmKnownConversations", "dmMutedPeers"],
  strangerFilter: ["dmStrangerFilter"],
  policy: ["policyPlaneReady", "dmLevels", "roomMutes", "dmRequests", "prefs", "mediaPolicy"],
  self: ["selfRelays", "selfDTags", "selfDocs"],
  concord: ["concordPlaneReady", "concord", "concordLeftCommunities", "concordLevels"],
  git: ["gitPlaneReady", "gitSubs", "concordLeftCommunities", "concordLevels"],
  signer: ["signer"],
} as const satisfies Record<string, readonly (keyof NativeConfigurePayload)[]>;

export type ConfigPlane = keyof typeof CONFIG_PLANES;
const PLANES = Object.keys(CONFIG_PLANES) as ConfigPlane[];

/** Sent with every configure, so the plugin can judge the account and every plane's authority. */
const META_KEYS = [
  "enabled", "locale", "userPubkey",
  "groupPlaneReady", "dmRelayPlaneReady", "dmRosterPlaneReady", "concordPlaneReady", "gitPlaneReady", "policyPlaneReady",
] as const satisfies readonly (keyof NativeConfigurePayload)[];

// A digest, not the content: the payload carries the signer's key and every stream's
// conversation key, which module state mustn't keep. One per object, and the hook
// memoizes its plane values, so an unchanged Concord config is never hashed twice.
const digests = new WeakMap<object, string>();
const encoder = new TextEncoder();
function serialize(value: unknown): string {
  if (value === undefined) return "";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  let out = digests.get(value);
  if (out === undefined) {
    out = bytesToHex(sha256(encoder.encode(JSON.stringify(value))).subarray(0, 16));
    digests.set(value, out);
  }
  return out;
}

export type PlaneSignatures = Record<ConfigPlane, string>;

/** Each plane's content, as a string equal exactly when the plane is. */
export function planeSignatures(payload: NativeConfigurePayload): PlaneSignatures {
  const out = {} as PlaneSignatures;
  for (const plane of PLANES) {
    out[plane] = CONFIG_PLANES[plane].map((key) => serialize(payload[key])).join("\u0000");
  }
  return out;
}

/** What a delta can't change: another account, or the service turned on or off, is sent whole. */
const ACCOUNT_KEYS = ["enabled", "locale", "userPubkey"] as const satisfies readonly (keyof NativeConfigurePayload)[];

function metaSignature(payload: NativeConfigurePayload): string {
  return ACCOUNT_KEYS.map((key) => serialize(payload[key])).join("\u0000");
}

/** The planes whose signatures differ. */
export function changedPlanes(next: PlaneSignatures, previous: Partial<PlaneSignatures>): ConfigPlane[] {
  return PLANES.filter((plane) => next[plane] !== previous[plane]);
}

/** `payload` cut to the meta keys and the keys of `planes`, marked as a delta on `base`. */
export function deltaPayload(
  payload: NativeConfigurePayload,
  planes: readonly ConfigPlane[],
  base: number,
): NativeConfigurePayload {
  const out: Record<string, unknown> = { delta: true, base, planes: [...planes] };
  for (const key of META_KEYS) if (payload[key] !== undefined) out[key] = payload[key];
  for (const plane of planes) {
    for (const key of CONFIG_PLANES[plane]) if (payload[key] !== undefined) out[key] = payload[key];
  }
  return out as unknown as NativeConfigurePayload;
}

interface Confirmed {
  rev: number;
  meta: string;
  planes: PlaneSignatures;
}

/** What the plugin holds, as of its last answer; undefined = unknown, send whole. */
let confirmed: Confirmed | undefined;
/** What the last queued configure asks for, so an identical one isn't queued again. */
let requested: { meta: string; planes: PlaneSignatures } | undefined;
let queue: Promise<void> = Promise.resolve();
let lastForcedAt = 0;
let lastForcedKey = "";

/** Every configure crossing the bridge, for the benchmark and the profiler. */
export const configureStats = { calls: 0, full: 0, delta: 0, stale: 0, planes: 0 };

/** For tests and account exit: the plugin's state is unknown again. */
export function resetNativeConfigState(): void {
  confirmed = undefined;
  requested = undefined;
  lastForcedAt = 0;
  lastForcedKey = "";
  for (const key of Object.keys(configureStats) as (keyof typeof configureStats)[]) configureStats[key] = 0;
}

async function send(payload: NativeConfigurePayload): Promise<number | undefined> {
  configureStats.calls++;
  const result = await ArmadaNotification.configure(payload);
  return typeof result?.rev === "number" ? result.rev : undefined;
}

/**
 * Configure the service with `payload`, sending only what the plugin doesn't
 * already hold. `force` resends everything (a stopped or stale service).
 * Serialized: each configure sees the previous one's confirmed revision.
 */
export function configureNative(payload: NativeConfigurePayload, force = false): Promise<void> {
  if (!payload.enabled) {
    const off = metaSignature(payload);
    if (requested?.meta === off && !force) return queue;
    requested = { meta: off, planes: {} as PlaneSignatures };
    queue = queue.catch(() => {}).then(async () => {
      confirmed = undefined;
      configureStats.full++;
      try {
        await send(payload);
      } catch (err) {
        if (requested?.meta === off) requested = undefined;
        throw err;
      }
    });
    return queue;
  }
  const planes = planeSignatures(payload);
  const meta = metaSignature(payload);
  const key = meta + "\u0001" + PLANES.map((p) => planes[p]).join("\u0001");
  const same = requested !== undefined && requested.meta === meta
    && changedPlanes(planes, requested.planes).length === 0;
  if (same && !force) return queue;
  if (force) {
    // One repair attempt per stopped snapshot; later polls may retry an OEM-refused FGS.
    const now = Date.now();
    if (key === lastForcedKey && now - lastForcedAt < 5_000) return queue;
    lastForcedKey = key;
    lastForcedAt = now;
  }
  requested = { meta, planes };
  queue = queue.catch(() => {}).then(async () => {
    try {
      const base = !force && confirmed?.meta === meta ? confirmed : undefined;
      const changed = base ? changedPlanes(planes, base.planes) : [...PLANES];
      if (base && changed.length === 0) return;
      if (base) {
        configureStats.delta++;
        configureStats.planes += changed.length;
        const rev = await send(deltaPayload(payload, changed, base.rev));
        if (rev !== undefined) {
          confirmed = { rev, meta, planes };
          return;
        }
        // Stale (the plugin's revision moved, or another account): send whole.
        configureStats.stale++;
      }
      configureStats.full++;
      const rev = await send(payload);
      confirmed = rev === undefined ? undefined : { rev, meta, planes };
    } catch (err) {
      confirmed = undefined;
      if (requested?.meta === meta && requested.planes === planes) requested = undefined;
      throw err;
    }
  });
  return queue;
}
