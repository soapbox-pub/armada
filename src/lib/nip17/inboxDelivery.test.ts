import { describe, expect, it, vi } from "vitest";

import {
  claimInboxRetry,
  deliverWrap,
  dropInboxMissRecipient,
  inboxMissesVersion,
  MAX_INBOX_POW,
  missedInboxes,
  noteInboxMiss,
  readInboxMiss,
  retryAfterAuth,
  retryForPow,
  splitMisses,
  subscribeInboxMisses,
  upfrontPow,
  type InboxMiss,
  type PublishWrap,
  type RecipientMiss,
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

  it("reports a relay silent past the deadline, then counts the inbox reached when it answers by the ceiling", async () => {
    // A socket opening on a phone's link, or a NIP-42 signer prompt, can hold the OK that long.
    const deadline = new AbortController();
    let answer!: () => void;
    const publish: PublishWrap = () => new Promise<void>((resolve) => (answer = resolve));
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A], [], deadline.signal, new AbortController().signal);

    deadline.abort(new DOMException("signal timed out", "TimeoutError"));
    await expect(delivery.inbox).resolves.toEqual({ pubkey: RECIPIENT, cause: "refused", refusals: [{ url: INBOX_A }] });
    answer();
    await expect(delivery.reached).resolves.toBe(true);
  });

  it("counts the inbox not reached once the ceiling passes without an answer", async () => {
    const deadline = new AbortController();
    const ceiling = new AbortController();
    const publish = relays({ [INBOX_A]: "silent" });
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A], [OWN], deadline.signal, ceiling.signal);

    deadline.abort(new DOMException("signal timed out", "TimeoutError"));
    await expect(delivery.inbox).resolves.toMatchObject({ cause: "refused" });
    ceiling.abort(new DOMException("signal timed out", "TimeoutError"));
    await expect(delivery.reached).resolves.toBe(false);
  });

  it("keeps a refusal before the deadline a refusal", async () => {
    const publish = relays({ [INBOX_A]: "blocked: not on the list" });
    const delivery = deliverWrap(publish, WRAP, RECIPIENT, [INBOX_A], [], new AbortController().signal, new AbortController().signal);

    await expect(delivery.inbox).resolves.toEqual({
      pubkey: RECIPIENT,
      cause: "refused",
      refusals: [{ url: INBOX_A, reason: "blocked: not on the list" }],
    });
    await expect(delivery.reached).resolves.toBe(false);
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

  it("tells inboxes that refused apart from recipients no inbox was found for", () => {
    const refused = { pubkey: "a".repeat(64), cause: "refused" as const, refusals: [{ url: INBOX_A }] };
    expect(splitMisses([refused, { pubkey: "b".repeat(64), cause: "no-inbox" }])).toEqual({
      refused: [refused],
      noInbox: ["b".repeat(64)],
    });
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

describe("upfrontPow", () => {
  it("mines before the first try only when every inbox relay is known to ask for work", () => {
    expect(upfrontPow([16, 16], 0)).toBe(16);
    // A relay that never said, or asks none, is tried as it is.
    expect(upfrontPow([16, undefined], 0)).toBe(0);
    expect(upfrontPow([16, 0], 0)).toBe(0);
    expect(upfrontPow([], 0)).toBe(0);
  });

  it("pays the cheapest ask, which lands the wrap on one of them", () => {
    expect(upfrontPow([16, 12], 0)).toBe(12);
  });

  it("adds nothing the configured difficulty already covers, or past the ceiling", () => {
    expect(upfrontPow([16], 16)).toBe(0);
    expect(upfrontPow([MAX_INBOX_POW + 4], 0)).toBe(0);
  });
});

describe("retryAfterAuth", () => {
  const miss = (refusals: { url: string; reason?: string }[]): RecipientMiss => ({
    pubkey: RECIPIENT,
    cause: "refused",
    refusals,
  });

  it("offers the same wrap again to inbox relays that were silent or asked for AUTH", async () => {
    // A prompting signer took longer to sign the AUTH than the send waited; the relay has the
    // wrap by now, and says so (a duplicate counts).
    const publish = relays({ [INBOX_A]: "duplicate: have this event" });
    const before = miss([{ url: INBOX_A }, { url: INBOX_B, reason: "auth-required: you must auth" }]);
    await expect(retryAfterAuth(before, WRAP, publish, 1000)).resolves.toBeUndefined();
    expect(publish.calls.sort()).toEqual([INBOX_A, INBOX_B]);
  });

  it("leaves a relay that refused for another reason alone", async () => {
    const publish = relays({});
    const before = miss([{ url: INBOX_A, reason: "blocked: members only" }]);
    await expect(retryAfterAuth(before, WRAP, publish, 1000)).resolves.toBe(before);
    expect(publish.calls).toEqual([]);
  });

  it("keeps the miss, with the new answers, when the relay still won't take it", async () => {
    const publish = relays({ [INBOX_A]: "restricted: the pubkey does not have access to this relay" });
    const before = miss([{ url: INBOX_A, reason: "auth-required: you must auth" }]);
    await expect(retryAfterAuth(before, WRAP, publish, 1000)).resolves.toEqual(
      miss([{ url: INBOX_A, reason: "restricted: the pubkey does not have access to this relay" }]),
    );
  });

  it("passes a no-inbox miss through", async () => {
    const noInbox: RecipientMiss = { pubkey: RECIPIENT, cause: "no-inbox" };
    await expect(retryAfterAuth(noInbox, WRAP, relays({}), 1000)).resolves.toBe(noInbox);
  });
});

describe("retryForPow", () => {
  const powMiss = (refusals: { url: string; reason?: string }[]): RecipientMiss => ({
    pubkey: RECIPIENT,
    cause: "refused",
    refusals,
  });
  const MINED: NostrEvent = { ...WRAP, id: "0".repeat(64) };

  it("mines to what the refusing relay's document asks and sends there alone", async () => {
    const publish = relays({});
    const rewrap = vi.fn(async () => MINED);
    const miss = powMiss([{ url: INBOX_A, reason: "pow: needs 12 bits" }, { url: INBOX_B }]);

    await expect(retryForPow(miss, publish, {
      floorOf: async (url) => (url === INBOX_A ? 12 : undefined),
      rewrap,
      minedTo: 0,
    }, 1000)).resolves.toBeUndefined();
    expect(rewrap).toHaveBeenCalledWith(12);
    expect(publish.calls).toEqual([INBOX_A]);
  });

  it("pays the cheapest of several asks, and sends only where that is enough", async () => {
    const publish = relays({});
    const rewrap = vi.fn(async () => MINED);
    const miss = powMiss([{ url: INBOX_A, reason: "pow: 20" }, { url: INBOX_B, reason: "pow: 16" }]);

    await retryForPow(miss, publish, {
      floorOf: async (url) => (url === INBOX_A ? 20 : 16),
      rewrap,
      minedTo: 0,
    }, 1000);
    expect(rewrap).toHaveBeenCalledWith(16);
    expect(publish.calls).toEqual([INBOX_B]);
  });

  it("keeps the miss, with the relay's new answer, when the mined wrap is refused too", async () => {
    const publish = relays({ [INBOX_A]: "blocked: members only" });
    const miss = powMiss([{ url: INBOX_A, reason: "pow: needs 12 bits" }, { url: INBOX_B }]);

    await expect(retryForPow(miss, publish, {
      floorOf: async () => 12,
      rewrap: async () => MINED,
      minedTo: 0,
    }, 1000)).resolves.toEqual(powMiss([{ url: INBOX_A, reason: "blocked: members only" }, { url: INBOX_B }]));
  });

  it("does no work it can't expect to help", async () => {
    const rewrap = vi.fn(async () => MINED);
    const retry = (floor: number | undefined, minedTo = 0) => ({ floorOf: async () => floor, rewrap, minedTo });
    const pow = powMiss([{ url: INBOX_A, reason: "pow: no" }]);

    // Not refused for work; no document to say how much; past the ceiling; already mined that far.
    const blocked = powMiss([{ url: INBOX_A, reason: "blocked: no" }]);
    await expect(retryForPow(blocked, relays({}), retry(12), 1000)).resolves.toBe(blocked);
    await expect(retryForPow(pow, relays({}), retry(undefined), 1000)).resolves.toBe(pow);
    await expect(retryForPow(pow, relays({}), retry(MAX_INBOX_POW + 1), 1000)).resolves.toBe(pow);
    await expect(retryForPow(pow, relays({}), retry(12, 12), 1000)).resolves.toBe(pow);
    const none: RecipientMiss = { pubkey: RECIPIENT, cause: "no-inbox" };
    await expect(retryForPow(none, relays({}), retry(12), 1000)).resolves.toBe(none);
    expect(rewrap).not.toHaveBeenCalled();
  });
});

describe("inbox misses", () => {
  const self = "f".repeat(64);
  const miss: InboxMiss = {
    rumorIds: ["rumor-1"],
    recipients: [{ pubkey: RECIPIENT, cause: "refused", refusals: [{ url: INBOX_A }] }],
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

  it("drops a recipient whose inbox took the message late, and the miss with its last one", () => {
    const other = "a".repeat(64);
    noteInboxMiss(self, "rumor-3", {
      ...miss,
      rumorIds: ["rumor-3"],
      group: true,
      recipients: [{ pubkey: RECIPIENT, cause: "refused", refusals: [{ url: INBOX_A }] }, { pubkey: other, cause: "refused", refusals: [{ url: INBOX_B }] }],
    });

    dropInboxMissRecipient(self, "rumor-3", RECIPIENT);
    expect(readInboxMiss(self, "rumor-3")?.recipients).toEqual([{ pubkey: other, cause: "refused", refusals: [{ url: INBOX_B }] }]);
    dropInboxMissRecipient(self, "rumor-3", other);
    expect(readInboxMiss(self, "rumor-3")).toBeUndefined();
    // Nothing to drop is no change.
    const before = inboxMissesVersion();
    dropInboxMissRecipient(self, "rumor-3", other);
    expect(inboxMissesVersion()).toBe(before);
  });

  it("lets one retry out at a time", () => {
    noteInboxMiss(self, "rumor-2", { ...miss, rumorIds: ["rumor-2"] });

    expect(claimInboxRetry(self, "rumor-2")).toMatchObject({ retrying: false });
    expect(readInboxMiss(self, "rumor-2")?.retrying).toBe(true);
    expect(claimInboxRetry(self, "rumor-2")).toBeUndefined();
    expect(claimInboxRetry(self, "absent")).toBeUndefined();
  });
});
