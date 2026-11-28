import { useQuery } from "@tanstack/react-query";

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
