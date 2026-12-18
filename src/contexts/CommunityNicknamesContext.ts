import { createContext, useContext } from "react";

import type { CommunityPicture } from "@/concord/lib/guestbook";

/**
 * The Nicknames members go by in the Concord Community being viewed (CORD-04 §10),
 * by pubkey. Absent outside a Community: global profile names.
 */
export const CommunityNicknamesContext = createContext<ReadonlyMap<string, string> | undefined>(undefined);

/** The pictures riding those Nicknames, by pubkey. Absent outside a Community: profile pictures. */
export const CommunityPicturesContext = createContext<ReadonlyMap<string, CommunityPicture> | undefined>(undefined);

export function useCommunityNickname(pubkey: string | undefined): string | undefined {
  const nicknames = useContext(CommunityNicknamesContext);
  return pubkey ? nicknames?.get(pubkey) : undefined;
}

export function useCommunityPicture(pubkey: string | undefined): CommunityPicture | undefined {
  const pictures = useContext(CommunityPicturesContext);
  return pubkey ? pictures?.get(pubkey) : undefined;
}
