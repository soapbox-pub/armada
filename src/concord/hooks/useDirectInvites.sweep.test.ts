// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NostrEvent } from "@nostrify/nostrify";

const h = vi.hoisted(() => ({
  consent: null as "allowed" | "declined" | null,
  needsApproval: true,
  /** What the one-time consent prompt answers when opened. */
  promptAnswer: "allowed" as "allowed" | "declined",
  prompts: 0,
  stored: [] as string[],
  cursor: 0,
}));

vi.mock("@/lib/decryptConsent", () => ({
  getDecryptConsent: () => h.consent,
  ensureDecryptConsent: async () => {
    h.prompts += 1;
    return h.promptAnswer;
  },
}));
vi.mock("@/lib/bulkDecryptGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bulkDecryptGate")>()),
  signerNeedsApproval: () => h.needsApproval,
}));
vi.mock("@/concord/lib/inviteRelays", () => ({
  recipientInboxRelays: async () => ["wss://inbox.test"],
  inviteDeliveryRelays: (relays: string[]) => relays,
}));
vi.mock("@/concord/lib/directInvite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/concord/lib/directInvite")>()),
  unwrapDirectInvite: async (wrap: NostrEvent) => ({
    sender: "b".repeat(64),
    rumor: { kind: 3313, content: "{}", tags: [], created_at: wrap.created_at, pubkey: "b".repeat(64) },
  }),
}));
vi.mock("@/concord/lib/inviteInbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/concord/lib/inviteInbox")>()),
  queryStoredInvites: async () => h.stored.map((wrapId) => ({ wrapId })),
  writeStoredInvites: async (_pubkey: string, records: { wrap: NostrEvent }[]) => {
    for (const { wrap } of records) h.stored.push(wrap.id);
  },
  inviteInboxSince: async () => 0,
  advanceInviteInboxCursor: async (_pubkey: string, at: number) => {
    h.cursor = Math.max(h.cursor, at);
  },
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user }) }));

import { sweepInviteInbox, useLockedInvites } from "@/concord/hooks/useDirectInvites";
import { lockedInvitesFor, releaseLockedInvites } from "@/concord/lib/inviteInbox";

const user = { pubkey: "a".repeat(64), method: "nip46", signer: { nip44: {} } } as never;

const WRAP = {
  id: "c".repeat(64),
  pubkey: "d".repeat(64),
  kind: 1059,
  created_at: 1_700_000_000,
  tags: [["p", "a".repeat(64)], ["k", "3313"]],
  content: "sealed",
  sig: "e".repeat(128),
} as NostrEvent;

function relaysHolding(wraps: NostrEvent[]) {
  const query = vi.fn(async () => wraps);
  return { nostr: { relay: () => ({ query }) } as never, query };
}

describe("sweepInviteInbox()", () => {
  beforeEach(() => {
    h.consent = null;
    h.needsApproval = true;
    h.promptAnswer = "allowed";
    h.prompts = 0;
    h.stored = [];
    h.cursor = 0;
    releaseLockedInvites(lockedInvitesFor("a".repeat(64)).map((w) => w.id));
  });

  it("looks for invites with a prompting signer, and asks nothing when none is waiting", async () => {
    const { nostr, query } = relaysHolding([]);
    expect(await sweepInviteInbox(nostr, user)).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
    expect(h.prompts).toBe(0);
  });

  it("opens the one consent prompt when an invite is waiting and nothing was decided", async () => {
    // An Amber/bunker login that never opened its DMs: the invite is the first thing to decrypt.
    const { nostr } = relaysHolding([WRAP]);
    expect(await sweepInviteInbox(nostr, user)).toBe(true);
    expect(h.prompts).toBe(1);
    expect(h.stored).toEqual([WRAP.id]);
    expect(h.cursor).toBe(WRAP.created_at);
  });

  it("holds an invite locked when decryption was declined, and leaves the cursor before it", async () => {
    h.consent = "declined";
    const { nostr } = relaysHolding([WRAP]);
    expect(await sweepInviteInbox(nostr, user)).toBe(false);
    expect(h.prompts).toBe(0);
    expect(h.stored).toEqual([]);
    expect(lockedInvitesFor("a".repeat(64)).map((w) => w.id)).toEqual([WRAP.id]);
    expect(h.cursor).toBe(0);
  });

  it("holds it too when the prompt is answered no", async () => {
    h.promptAnswer = "declined";
    const { nostr } = relaysHolding([WRAP]);
    await sweepInviteInbox(nostr, user);
    expect(h.prompts).toBe(1);
    expect(lockedInvitesFor("a".repeat(64))).toHaveLength(1);
  });

  it("opens without asking for a local key", async () => {
    h.needsApproval = false;
    const { nostr } = relaysHolding([WRAP]);
    expect(await sweepInviteInbox(nostr, user)).toBe(true);
    expect(h.prompts).toBe(0);
  });

  it("scans the joined Communities' relays too, where a role change's catch-up is sent (Vector `settle_access`)", async () => {
    h.consent = "allowed";
    const asked: string[] = [];
    const nostr = { relay: (url: string) => ({ query: async () => {
      asked.push(url);
      return [];
    } }) } as never;
    await sweepInviteInbox(nostr, user, undefined, ["wss://community.test", "wss://inbox.test"]);
    expect(asked.sort()).toEqual(["wss://community.test", "wss://inbox.test"]);
  });
});

describe("useLockedInvites()", () => {
  beforeEach(() => {
    h.consent = "declined";
    h.needsApproval = true;
    h.prompts = 0;
    h.stored = [];
    h.cursor = 0;
    releaseLockedInvites(lockedInvitesFor("a".repeat(64)).map((w) => w.id));
  });

  it("counts held invites and opens them on the user's tap", async () => {
    await sweepInviteInbox(relaysHolding([WRAP]).nostr, user);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useLockedInvites(), { wrapper });
    expect(result.current.count).toBe(1);

    await act(() => result.current.open());
    expect(h.stored).toEqual([WRAP.id]);
    expect(h.cursor).toBe(WRAP.created_at);
    await waitFor(() => expect(result.current.count).toBe(0));
  });
});
