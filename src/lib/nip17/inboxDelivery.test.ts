import { describe, expect, it, vi } from "vitest";

import {
  claimInboxRetry,
  deliverWrap,
  inboxMissesVersion,
  missedInboxes,
  noteInboxMiss,
  readInboxMiss,
  subscribeInboxMisses,
  type InboxMiss,
  type PublishWrap,
} from "@/lib/nip17/inboxDelivery";

import type { NostrEvent } from "@nostrify/nostrify";

const WRAP: NostrEvent = {
  id: "w".repeat(64),
  pubkey: "e".repeat(64),
  created_at: 1_700_000_000,
  kind: 1059,
  tags: [["p", "r".repeat(64)]],
  content: "sealed",
  sig: "s".repeat(128),
};
const RECIPIENT = "r".repeat(64);
const INBOX_A = "wss://inbox-a.example";
const INBOX_B = "wss://inbox-b.example";
const OWN = "wss://own.example";

/** Each relay's answer: accept, refuse with a reason, or stay silent until the deadline. */
function relays(answers: Record<string, "ok" | "silent" | string>): PublishWrap & { calls: string[] } {
  const calls: string[] = [];
  const publish = (url: string, _wrap: NostrEvent, signal: AbortSignal) => {
    calls.push(url);
    const answer = answers[url] ?? "ok";
    if (answer === "ok") return Promise.resolve();
    if (answer === "silent") {
      return new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    return Promise.reject(new Error(answer));
  };
  return Object.assign(publish, { calls });
}

describe("deliverWrap", () => {
  it("stores on the sender's relays and reports each inbox relay that refused or stayed silent", async () => {
    // A punt relay wanting proof of work, beside one that never answers: the message is
    // stored (our relay took it) yet the recipient's app has nowhere to find it.
    const deadline = new AbortController();
    const publish = relays({ [INBOX_A]: "pow: difficulty 0 is less than 16", [INBOX_B]: "silent" });
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A, INBOX_B], [OWN], deadline.signal);

    await expect(delivery.stored).resolves.toBeUndefined();
    deadline.abort(new DOMException("signal timed out", "TimeoutError"));
    await expect(delivery.inbox).resolves.toEqual({
      pubkey: RECIPIENT,
      cause: "refused",
      refusals: [
        { url: INBOX_A, reason: "pow: difficulty 0 is less than 16" },
        { url: INBOX_B },
      ],
    });
  });

  it("counts the inbox reached once any relay on it takes the wrap, without waiting for the rest", async () => {
    const deadline = new AbortController();
    const publish = relays({ [INBOX_A]: "silent" });
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A, INBOX_B], [OWN], deadline.signal);

    await expect(delivery.inbox).resolves.toBeUndefined();
    expect(deadline.signal.aborted).toBe(false);
  });

  it("counts a relay that already holds the wrap as having taken it", async () => {
    const publish = relays({ [INBOX_A]: "duplicate: already have this event" });
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A], [], new AbortController().signal);

    await expect(delivery.stored).resolves.toBeUndefined();
    await expect(delivery.inbox).resolves.toBeUndefined();
  });

  it("reports a recipient with no inbox list as missed even though the send was stored", async () => {
    const delivery = deliverWrap(relays({}), WRAP, RECIPIENT, [], [OWN], new AbortController().signal);

    await expect(delivery.stored).resolves.toBeUndefined();
    await expect(delivery.inbox).resolves.toEqual({ pubkey: RECIPIENT, cause: "no-inbox" });
  });

  it("fails the store when no relay takes the wrap", async () => {
    const publish = relays({ [INBOX_A]: "blocked: not on the list", [OWN]: "restricted: members only" });
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A], [OWN], new AbortController().signal);

    await expect(delivery.stored).rejects.toThrow("blocked: not on the list");
    await expect(delivery.inbox).resolves.toMatchObject({ cause: "refused" });
  });

  it("publishes once to a relay that is both an inbox and one of the sender's", async () => {
    const publish = relays({});
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A, OWN], [OWN], new AbortController().signal);

    await delivery.stored;
    await delivery.inbox;
    expect(publish.calls).toEqual([INBOX_A, OWN]);
  });

  it("lists only the recipients whose inbox missed", async () => {
    const publish = relays({ [INBOX_A]: "blocked: no" });
    const signal = new AbortController().signal;
    const missed = await missedInboxes([
      deliverWrap(publish, WRAP, "a".repeat(64), [INBOX_A], [OWN], signal),
      deliverWrap(publish, WRAP, "b".repeat(64), [INBOX_B], [OWN], signal),
    ]);

    expect(missed.map((miss) => miss.pubkey)).toEqual(["a".repeat(64)]);
  });
});

describe("inbox misses", () => {
  const self = "f".repeat(64);
  const miss: InboxMiss = {
    rumorIds: ["rumor-1"],
    recipients: [{ pubkey: RECIPIENT, cause: "no-inbox" }],
    group: false,
    retrying: false,
  };

  it("keeps one miss per account and message, telling subscribers of each change", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeInboxMisses(listener);
    const before = inboxMissesVersion();

    noteInboxMiss(self, "rumor-1", miss);
    expect(readInboxMiss(self, "rumor-1")).toBe(miss);
    expect(readInboxMiss("0".repeat(64), "rumor-1")).toBeUndefined();

    noteInboxMiss(self, "rumor-1", undefined);
    expect(readInboxMiss(self, "rumor-1")).toBeUndefined();
    // Clearing what isn't there is no change.
    noteInboxMiss(self, "rumor-1", undefined);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(inboxMissesVersion()).toBe(before + 2);
    unsubscribe();
  });

  it("lets one retry out at a time", () => {
    noteInboxMiss(self, "rumor-2", { ...miss, rumorIds: ["rumor-2"] });

    expect(claimInboxRetry(self, "rumor-2")).toMatchObject({ retrying: false });
    expect(readInboxMiss(self, "rumor-2")?.retrying).toBe(true);
    expect(claimInboxRetry(self, "rumor-2")).toBeUndefined();
    expect(claimInboxRetry(self, "absent")).toBeUndefined();
  });
});
