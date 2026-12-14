import { describe, expect, it } from "vitest";

import { confirmedWithoutInbox, keepFoundInbox, unansweredInbox } from "@/lib/nip17/peerInbox";

const found = { relays: ["wss://inbox.test"], confirmed: true };
const unanswered = { relays: [], confirmed: false };
const none = { relays: [], confirmed: true };

describe("peer inbox answers", () => {
  it("keeps an inbox found before over a lookup that got no answer", () => {
    expect(keepFoundInbox(found, unanswered)).toBe(found);
    expect(unansweredInbox(keepFoundInbox(undefined, unanswered))).toBe(true);
  });

  it("takes a lookup that did answer, a confirmed absence or a newer list included", () => {
    expect(keepFoundInbox(found, none)).toBe(none);
    const moved = { relays: ["wss://elsewhere.test"], confirmed: true };
    expect(keepFoundInbox(found, moved)).toBe(moved);
  });

  it("calls only a confirmed absence no inbox", () => {
    expect(confirmedWithoutInbox(none)).toBe(true);
    expect(confirmedWithoutInbox(unanswered)).toBe(false);
    expect(confirmedWithoutInbox(found)).toBe(false);
  });
});
