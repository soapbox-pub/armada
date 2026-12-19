import { useMemo } from "react";

import { APP_BLOSSOM_SERVERS, lookupBlossomServers } from "@/lib/blossom";
import { useAppConfigField } from "@/hooks/useAppConfigField";

/**
 * The viewer's Blossom servers to find blobs on, stable across renders. Reads
 * the context directly (app defaults without a provider) since it sits under
 * every avatar. Its own module to avoid a cycle between `useBlossomCandidates`
 * and `useMediaPolicy`.
 */
export function useBlossomServers(): string[] {
  const blossomServerMetadata = useAppConfigField("blossomServerMetadata");
  return useMemo(
    () => blossomServerMetadata ? lookupBlossomServers(blossomServerMetadata) : [...APP_BLOSSOM_SERVERS],
    [blossomServerMetadata],
  );
}
