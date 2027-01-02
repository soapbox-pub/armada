// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import {
  _flushUnreadSnapshotForTests,
  clearUnreadSnapshotMemory,
  recallUnreadScan,
  rememberUnreadScan,
  UNREAD_SNAPSHOT_MAX_CHANNELS,
} from "@/concord/lib/unreadSnapshot";

const ME = "a".repeat(64);
const OTHER = "b".repeat(64);

/** The app closing and opening again. */
function relaunch() {
  _flushUnreadSnapshotForTests();
  clearUnreadSnapshotMemory();
}

beforeEach(() => {
  localStorage.clear();
  clearUnreadSnapshotMemory();
});

describe("unreadSnapshot", () => {
  it("survives a relaunch", () => {
    rememberUnreadScan(ME, "ch1", 200, 150);
    relaunch();
    expect(recallUnreadScan(ME, "ch1")).toEqual([200, 150]);
  });

  it("forgets a channel with nothing countable", () => {
    rememberUnreadScan(ME, "ch1", 200, 0);
    rememberUnreadScan(ME, "ch1", 0, 0);
    relaunch();
    expect(recallUnreadScan(ME, "ch1")).toBeUndefined();
  });

  it("keeps accounts apart", () => {
    rememberUnreadScan(ME, "ch1", 200, 0);
    expect(recallUnreadScan(OTHER, "ch1")).toBeUndefined();
    relaunch();
    expect(recallUnreadScan(OTHER, "ch1")).toBeUndefined();
    expect(recallUnreadScan(ME, "ch1")).toEqual([200, 0]);
  });

  it("drops a pending write on logout's clear", () => {
    rememberUnreadScan(ME, "ch1", 200, 0);
    clearUnreadSnapshotMemory();
    expect(localStorage.getItem(`armada:concord-unread:${ME}`)).toBeNull();
    expect(recallUnreadScan(ME, "ch1")).toBeUndefined();
  });

  it("ignores a malformed stored value", () => {
    localStorage.setItem(`armada:concord-unread:${ME}`, JSON.stringify({ ch1: [1, 2], ch2: "x", ch3: [1] }));
    expect(recallUnreadScan(ME, "ch1")).toEqual([1, 2]);
    expect(recallUnreadScan(ME, "ch2")).toBeUndefined();
    expect(recallUnreadScan(ME, "ch3")).toBeUndefined();
  });

  it("keeps the channels active most recently past the cap", () => {
    for (let i = 0; i <= UNREAD_SNAPSHOT_MAX_CHANNELS; i++) rememberUnreadScan(ME, `ch${i}`, i + 1, 0);
    relaunch();
    expect(recallUnreadScan(ME, "ch0")).toBeUndefined();
    expect(recallUnreadScan(ME, `ch${UNREAD_SNAPSHOT_MAX_CHANNELS}`)).toEqual([UNREAD_SNAPSHOT_MAX_CHANNELS + 1, 0]);
  });
});
