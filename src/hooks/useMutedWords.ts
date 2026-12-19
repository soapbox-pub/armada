import { useContext, useMemo, useSyncExternalStore } from "react";

import { MutedWordExemptContext } from "@/contexts/MutedWordExemptContext";
import { getActivePubkey, subscribeActivePubkey } from "@/lib/activeAccount";
import { compileMutedWords, type MutedWordFilter } from "@/lib/mutedWords";
import { useAppConfigField } from "@/hooks/useAppConfigField";

const NO_WORDS: string[] = [];

/** The last filter built: every caller has the same inputs, and stores memoize verdicts by its identity. */
let last: { words: string[]; self: string | null; exempt: ReadonlySet<string>; filter: MutedWordFilter | null } | undefined;

function filterFor(words: string[], self: string | null, exempt: ReadonlySet<string>): MutedWordFilter | null {
  if (last?.words === words && last.self === self && last.exempt === exempt) return last.filter;
  const matches = compileMutedWords(words);
  const filter: MutedWordFilter | null = matches
    && ((message) => message.pubkey !== self && !exempt.has(message.pubkey) && matches(message.content));
  last = { words, self, exempt, filter };
  return filter;
}

/**
 * Whether a message trips the user's muted words; `null` when none are set. Own messages never
 * do, nor those of people they follow with `exemptFollowsFromMutedWords` on.
 */
export function useMutedWordFilter(): MutedWordFilter | null {
  // Context and account-marker reads, so timelines still render without the app's providers.
  const words = useAppConfigField("mutedWords") ?? NO_WORDS;
  const exempt = useContext(MutedWordExemptContext);
  const self = useSyncExternalStore(subscribeActivePubkey, getActivePubkey);
  return useMemo(() => filterFor(words, self, exempt), [words, self, exempt]);
}
