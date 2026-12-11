import { createContext } from "react";

/** Stable identity, so a consumer's `useMemo` on the set doesn't rerun. */
export const NO_ONE: ReadonlySet<string> = new Set();

/**
 * Who muted words are not applied to: the accounts the user follows, with
 * `AppConfig.exemptFollowsFromMutedWords` on. Outside the provider, nobody.
 */
export const MutedWordExemptContext = createContext<ReadonlySet<string>>(NO_ONE);
