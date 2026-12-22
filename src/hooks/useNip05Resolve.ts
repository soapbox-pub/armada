import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { parseNip05Address } from "@/lib/nip05Address";
import { lookupNip05, type Nip05Lookup } from "@/lib/nip05Lookup";

import type { Nip05Address } from "@/lib/nip05Address";

/** Resolve NIP-05 via `.well-known/nostr.json` (`lookupNip05`; the domain is untrusted). */
export function useNip05Resolve(address: Nip05Address | undefined) {
  return useQuery<Nip05Lookup>({
    queryKey: ["nip05-resolve", address?.address.toLowerCase()],
    queryFn: () => (address ? lookupNip05(address) : Promise.resolve({ status: "absent" } as const)),
    enabled: !!address,
    staleTime: 60 * 60 * 1000,
    gcTime: 2 * 60 * 60 * 1000,
    retry: 1,
  });
}

/**
 * A profile's NIP-05 identifier as shown, only once its domain confirms it for
 * this pubkey; undefined while checking, when it doesn't, or when it couldn't
 * be reached. Anyone can put any `nip05` in their profile.
 */
export function useVerifiedNip05(pubkey: string, nip05: string | undefined): string | undefined {
  const address = useMemo(() => (nip05 ? parseNip05Address(nip05) : undefined), [nip05]);
  const resolve = useNip05Resolve(address);
  const data = resolve.data;
  return address && data?.status === "found" && data.pubkey === pubkey.toLowerCase() ? address.display : undefined;
}
