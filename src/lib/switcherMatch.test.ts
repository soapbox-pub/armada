import { nip19 } from "nostr-tools";
import { describe, expect, it } from "vitest";

import { switcherScore, switcherValue } from "@/lib/switcherMatch";

const pubkey = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
const npub = nip19.npubEncode(pubkey);

describe("switcherScore", () => {
  it("doesn't match a DM by letters scattered through its npub or hex key", () => {
    const dm = switcherValue("dm", "Bob", `bob ${pubkey} ${npub}`, pubkey);
    for (const query of ["armada", "general", "dev", "zap"]) {
      expect(switcherScore(dm, query)).toBe(0);
    }
  });

  it("still finds a DM by a pasted npub or hex prefix", () => {
    const dm = switcherValue("dm", "Bob", `bob ${pubkey} ${npub}`, pubkey);
    expect(switcherScore(dm, npub.slice(0, 12))).toBeGreaterThan(0);
    expect(switcherScore(dm, pubkey.slice(0, 8))).toBeGreaterThan(0);
  });

  it("orders exact, prefix, word prefix and substring name matches", () => {
    const score = (name: string) => switcherScore(switcherValue("channel", name, "", name), "dev");
    expect(score("dev")).toBeGreaterThan(score("development"));
    expect(score("development")).toBeGreaterThan(score("armada-dev"));
    expect(score("armada-dev")).toBeGreaterThan(score("webdevs"));
    expect(score("webdevs")).toBeGreaterThan(0);
    expect(score("general")).toBe(0);
  });

  it("matches a channel by its server below a channel by its own name", () => {
    const byServer = switcherValue("channel", "general", "Armada", "a::general");
    const byName = switcherValue("channel", "armada", "Soapbox", "b::armada");
    expect(switcherScore(byServer, "armada")).toBeGreaterThan(0);
    expect(switcherScore(byName, "armada")).toBeGreaterThan(switcherScore(byServer, "armada"));
  });

  it("offers a server's last-open channel just ahead of the server", () => {
    const space = switcherValue("space", "Soapbox", "", "c2:soap");
    const recent = switcherValue("recentChannel", "random", "Soapbox", "c2:soap::random");
    const other = switcherValue("channel", "general", "Soapbox", "c2:soap::general");
    for (const query of ["soapbox", "soap"]) {
      expect(switcherScore(recent, query)).toBeGreaterThan(switcherScore(space, query));
      expect(switcherScore(space, query)).toBeGreaterThan(switcherScore(other, query));
    }
  });

  it("doesn't put a server's last channel above a channel the query names exactly", () => {
    const recent = switcherValue("recentChannel", "random", "Armada Test", "c2:t::random");
    const named = switcherValue("channel", "armada", "Soapbox", "c2:s::armada");
    expect(switcherScore(named, "armada")).toBeGreaterThan(switcherScore(recent, "armada"));
  });

  it("ignores a leading # and accents", () => {
    const channel = switcherValue("channel", "Café", "", "k");
    expect(switcherScore(channel, "#cafe")).toBe(1);
  });

  it("keeps every message hit, which the content search already matched", () => {
    const message = switcherValue("message", "see you there", "", "msg:1");
    expect(switcherScore(message, "armada")).toBeGreaterThan(0);
  });
});
