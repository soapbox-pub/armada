/**
 * The route a DM notification carries when whoever showed it couldn't open the
 * gift wrap (a worker without the signer): the DM page opens that one wrap with
 * the user's signer and moves to its conversation. Dependency-free: sw.js
 * bundles it.
 */

export function dmWrapRoute(wrapId: string): string {
  return `/dm?wrap=${encodeURIComponent(wrapId)}`;
}

/** The wrap id a `/dm` search string names, or undefined. */
export function parseDmWrapRoute(search: string): string | undefined {
  const wrapId = new URLSearchParams(search).get("wrap")?.toLowerCase();
  return wrapId && /^[0-9a-f]{64}$/.test(wrapId) ? wrapId : undefined;
}
