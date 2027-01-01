/**
 * A join the Community List doesn't hold (a pending join, kept while the list won't
 * decrypt and so refuses the write) still collects this member's writer keys, and
 * nothing more: the duties owed to others wait for the list.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CommunityListEntry } from "@/concord/lib/communityList";

const h = vi.hoisted(() => ({
  joined: [] as CommunityListEntry[],
  live: [] as CommunityListEntry[],
  writer: [] as string[],
  duties: [] as string[],
  rekey: [] as string[],
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: "ab".repeat(32) } }) }));
vi.mock("@/hooks/useBootGateOpen", () => ({ useBootGateOpen: () => true }));
vi.mock("@/concord/hooks/useCommunityList", () => ({
  useJoinedCommunities: () => h.joined,
  useLiveCommunities: () => h.live,
}));
vi.mock("@/concord/lib/communityList", () => ({
  rehydrateCommunity: (e: CommunityListEntry) => ({ idHex: e.community_id }),
}));
vi.mock("@/concord/lib/control", () => ({ controlFoldKey: (id: string) => id, readControlFold: async () => undefined }));
vi.mock("@/lib/foldedCache", () => ({ onFoldedWrite: () => () => {} }));
vi.mock("@/concord/hooks/useWriterAccess", () => ({ useWriterAccess: (c: { idHex: string }) => void h.writer.push(c.idHex) }));
vi.mock("@/concord/hooks/useAccessDuty", () => ({ useAccessDuty: (c: { idHex: string }) => void h.duties.push(c.idHex) }));
vi.mock("@/concord/hooks/useChannelAccess", () => ({ useChannelAccess: () => {}, useHistoryAccess: () => {} }));
vi.mock("@/concord/hooks/useRosterSettler", () => ({ useRosterSettler: () => {} }));
vi.mock("@/concord/hooks/useRekey", () => ({
  useRekeyWatch: (c: { idHex: string }) => void h.rekey.push(c.idHex),
  useChannelRekeyWatch: () => {},
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: () => {} }),
  useQuery: () => ({ data: true }),
}));

const { CommunityDuties } = await import("@/concord/components/CommunityDuties");

const entry = (id: string) => ({ community_id: id }) as unknown as CommunityListEntry;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("collects writer keys for a pending join, and runs the duties only for listed communities", async () => {
  h.joined = [entry("aa")];
  h.live = [entry("aa"), entry("bb")];
  render(<CommunityDuties />);
  await act(async () => void vi.advanceTimersByTime(5_000));
  expect(new Set(h.writer)).toEqual(new Set(["aa", "bb"]));
  expect(new Set(h.duties)).toEqual(new Set(["aa"]));
  // Rotations are watched for every community, a pending join included (stranding is at the join).
  expect(new Set(h.rekey)).toEqual(new Set(["aa", "bb"]));
});
