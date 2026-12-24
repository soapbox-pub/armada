/**
 * The Channel system messages (join lines) go to — an Armada client convention (see
 * CORD.md). One pointer on the Community's metadata, `custom["armada.system_channel"]
 * = { channel: <id hex> | null }`, so there is only ever one destination: `null` is
 * "none", an absent or malformed member is "choose automatically".
 */

import type { CommunityMetadata } from "@/concord/lib/types";

export const ARMADA_SYSTEM_CHANNEL_METADATA_KEY = "armada.system_channel";

/** A Channel id, `null` for none, `undefined` for the automatic choice. */
export type SystemChannelChoice = string | null | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The Community's chosen system-message Channel, as stored. */
export function systemChannelChoice(metadata: CommunityMetadata | undefined): SystemChannelChoice {
  const extension = metadata && isRecord(metadata.custom) ? metadata.custom[ARMADA_SYSTEM_CHANNEL_METADATA_KEY] : undefined;
  if (!isRecord(extension)) return undefined;
  if (extension.channel === null) return null;
  if (typeof extension.channel === "string" && /^[0-9a-f]{64}$/i.test(extension.channel)) return extension.channel.toLowerCase();
  return undefined;
}

/** Metadata with the choice set (or cleared to automatic), other extensions untouched. */
export function withSystemChannel(metadata: CommunityMetadata, choice: SystemChannelChoice): CommunityMetadata {
  const custom: Record<string, unknown> = isRecord(metadata.custom) ? { ...metadata.custom } : {};
  if (choice === undefined) delete custom[ARMADA_SYSTEM_CHANNEL_METADATA_KEY];
  else custom[ARMADA_SYSTEM_CHANNEL_METADATA_KEY] = { channel: choice };
  const next: CommunityMetadata = { ...metadata };
  if (Object.keys(custom).length > 0) next.custom = custom;
  else delete next.custom;
  return next;
}
