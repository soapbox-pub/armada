/**
 * The ONLY table of per-tenant policies: {@link TermPolicy}s and kept kinds
 * (engines never interpret tenant ids); two spellings would silently file rows
 * under terms nothing reads, or let a delete through. Mirrored by Electron main
 * (`electronMain.ts`), Android `TermPolicies.kt` and iOS `TermPolicies.swift`.
 * Keep dependency-light: bundled into `electron/db.cjs`.
 */

import { COMMUNITY_TENANT_PREFIX, PLANE_KINDS } from "@/concord/lib/kinds";
import { DM17_TENANT_PREFIX, dmTermPolicy } from "@/lib/nip17/conversation";

import type { TenantOpts, TermPolicy } from "./types";

/** Tenant id prefix → the policy for every tenant under it. */
const POLICIES: ReadonlyArray<readonly [prefix: string, policy: TermPolicy]> = [
  // A NIP-17 conversation is a participant SET (see `nip17/conversation.ts`).
  [DM17_TENANT_PREFIX, dmTermPolicy],
];

/** Tenant id prefix → the kinds a kind 5 never deletes there. */
const KEPT: ReadonlyArray<readonly [prefix: string, kinds: ReadonlySet<number>]> = [
  // Kind 5 is a Chat Plane kind (CORD-02 Appendix B). Control changes only by
  // editions (CORD-04 §1) and the Guestbook by its own rumors (CORD-02 §5).
  [COMMUNITY_TENANT_PREFIX, PLANE_KINDS],
];

/**
 * BUMP THIS whenever any policy changes what it derives; otherwise on-disk rows
 * silently keep old terms. A mismatch drops and re-derives the tenant's terms.
 * Must equal `TermPolicies.GENERATION` (Kotlin) and `.generation` (Swift) — they
 * share one file, or every open rebuilds forever.
 *
 *   1  `conv:<peers>`.
 *   2  adds `convmsg:<peers>` and `convmine:<peers>` (conversation list as a collapse).
 *   3  only 64-char lowercase-hex `p` values name participants.
 */
export const TERM_GENERATION = 3;

/** The policy for `tenantId`, or `undefined` (term reads then match nothing). */
export function termPolicyFor(tenantId: string): TermPolicy | undefined {
  return POLICIES.find(([prefix]) => tenantId.startsWith(prefix))?.[1];
}

/** The kinds a kind 5 never deletes in `tenantId`, or `undefined` for none. */
export function keptKindsFor(tenantId: string): ReadonlySet<number> | undefined {
  return KEPT.find(([prefix]) => tenantId.startsWith(prefix))?.[1];
}

/** {@link termPolicyFor} and {@link keptKindsFor} as `tenant()` options. */
export function tenantOptsFor(tenantId: string): TenantOpts {
  const terms = termPolicyFor(tenantId);
  const keptKinds = keptKindsFor(tenantId);
  return {
    ...(terms ? { terms, termsGeneration: TERM_GENERATION } : {}),
    ...(keptKinds ? { keptKinds } : {}),
  };
}
