import { nip19 } from "nostr-tools";
import { describe, expect, it } from "vitest";

import { switcherScore, switcherValue } from "@/lib/switcherMatch";

const pubkey = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
const npub = nip19.npubEncode(pubkey);
const NOW = 1_800_000_000;
const DAY = 86400;
const score = (value: string, query: string) => switcherScore(value, query, NOW);

describe("switcherScore", () => {
  it("never matches a DM by its npub or hex key", () => {
    const dm = switcherValue("dm", "Bob", `bob ${pubkey} ${npub}`, pubkey);
    for (const query of ["armada", "general", "dev", "zap", npub.slice(0, 12), npub, pubkey.slice(0, 8)]) {
      expect(score(dm, query)).toBe(0);
    }
  });

  it("finds a DM by any of its people's names or handles", () => {
    const dm = switcherValue("dm", "Derek Ross", "Derek Ross derekross derek@armada.buzz", pubkey);
    expect(score(dm, "derek")).toBeGreaterThan(0.75);
    expect(score(dm, "derekross")).toBe(1);
    expect(score(dm, "@derek")).toBeGreaterThan(0.75);
    expect(score(dm, "ross")).toBeGreaterThan(0.6);
  });

  it("doesn't match a DM by its NIP-05 domain", () => {
    const dm = switcherValue("dm", "Derek", "derek derek@armada.buzz", pubkey);
    expect(score(dm, "armada")).toBe(0);
  });

  it("ranks closer matches higher: exact, then prefix, word prefix, substring and a typo", () => {
    const of = (name: string) => score(switcherValue("channel", name, "", name), "devs");
    expect(of("devs")).toBe(1);
    expect(of("devs")).toBeGreaterThan(of("devstuff"));
    expect(of("devstuff")).toBeGreaterThan(of("armada-devstuff"));
    expect(of("armada-devstuff")).toBeGreaterThan(of("webdevsite"));
    expect(of("webdevsite")).toBeGreaterThan(of("dves"));
    expect(of("dves")).toBeGreaterThan(0);
    expect(of("general")).toBe(0);
  });

  it("ranks a prefix covering more of the name higher", () => {
    const of = (name: string) => score(switcherValue("channel", name, "", name), "arm");
    expect(of("armada")).toBeGreaterThan(of("armadillo-enthusiasts"));
  });

  it("ranks the same match by recency, but not across closeness tiers", () => {
    const fresh = score(switcherValue("channel", "random", "", "a", NOW - 60), "ran");
    const stale = score(switcherValue("channel", "random", "", "b", NOW - 60 * DAY), "ran");
    const never = score(switcherValue("channel", "random", "", "c"), "ran");
    expect(fresh).toBeGreaterThan(stale);
    expect(stale).toBeGreaterThan(never);
    const exactNever = score(switcherValue("channel", "ran", "", "d"), "ran");
    expect(exactNever).toBeGreaterThan(fresh);
  });

  it("puts a channel or server named exactly above a DM merely starting with the query", () => {
    const channel = switcherValue("channel", "armada", "Soapbox", "c2:x::y");
    const dm = switcherValue("dm", "armadafan", "armadafan", pubkey, NOW);
    expect(score(channel, "armada")).toBeGreaterThan(score(dm, "armada"));
  });

  it("matches a channel by its server below a channel by its own name", () => {
    const byServer = switcherValue("channel", "general", "Armada", "a::general");
    const byName = switcherValue("channel", "armada", "Soapbox", "b::armada");
    expect(score(byServer, "armada")).toBeGreaterThan(0);
    expect(score(byName, "armada")).toBeGreaterThan(score(byServer, "armada"));
  });

  it("offers a server's last-open channel just ahead of the server, however recent the server", () => {
    const space = switcherValue("space", "Soapbox", "", "c2:soap", NOW);
    const recent = switcherValue("recentChannel", "random", "Soapbox", "c2:soap::random", NOW - 30 * DAY);
    const other = switcherValue("channel", "general", "Soapbox", "c2:soap::general", NOW);
    for (const query of ["soapbox", "soap"]) {
      expect(score(recent, query)).toBeGreaterThan(score(space, query));
      expect(score(space, query)).toBeGreaterThan(score(other, query));
    }
  });

  it("doesn't put a server's last channel above a channel the query names exactly", () => {
    const recent = switcherValue("recentChannel", "random", "Armada Test", "c2:t::random", NOW);
    const named = switcherValue("channel", "armada", "Soapbox", "c2:s::armada");
    expect(score(named, "armada")).toBeGreaterThan(score(recent, "armada"));
  });

  it("ignores a leading # and accents", () => {
    expect(score(switcherValue("channel", "Café", "", "k"), "#cafe")).toBe(1);
  });
});
