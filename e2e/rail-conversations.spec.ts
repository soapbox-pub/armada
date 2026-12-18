import { expect, test } from "@playwright/test";
import { getEventHash } from "nostr-tools";

import { loginAs, makePerson, profilesOf, settle, type Person } from "./screenshotWorld";
import type { SeedPayload } from "./screenshotSeed";

test("all rail conversations stay visible and follow incoming and outgoing activity", async ({ page }, testInfo) => {
  test.slow();
  // A throwaway account and an offline fixture: nothing reaches a real relay.
  await page.routeWebSocket("**", (socket) => socket.close());
  const me = makePerson("viewer", "", 160);
  const peers = ["Alice", "Bob", "Carla", "Diego", "Eve"].map((name, index) => makePerson(name, "", 160 + index * 20));
  const now = Math.floor(Date.now() / 1000);
  const message = (peer: Person, author: Person, createdAt: number, content: string) => {
    const tags = [["p", author.pubkey === me.pubkey ? peer.pubkey : me.pubkey]];
    const rumor = { pubkey: author.pubkey, kind: 14, created_at: createdAt, content, tags };
    return { rumorId: getEventHash(rumor), author: author.pubkey, peers: [peer.pubkey], createdAt, content, tags, kind: 14 };
  };
  await loginAs(page, me);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate(({ pubkey, keys }) => {
    localStorage.setItem(`armada:app-config:${pubkey}`, JSON.stringify({
      appRelays: [], communityRelays: [], dmRelays: [],
      showRecentRailDms: true, recentRailDmsMode: "all", acceptedDms: keys,
      railLayout: [{ type: "item", key: `dm:${keys[0]}` }],
    }));
  }, { pubkey: me.pubkey, keys: peers.map((peer) => peer.pubkey) });
  const payload: SeedPayload = {
    self: me.pubkey,
    profiles: profilesOf([me, ...peers], now - 1000),
    messages: peers.map((peer, index) => message(peer, me, now - 100 - index * 10, `Message to ${peer.name}`)),
  };
  await page.evaluate((value) => window.__armadaSeed!(value), payload);
  await page.goto("/dm");
  const bubbles = page.locator("[data-recent-dm]");
  await settle(page, () => bubbles.count().then((count) => count === peers.length));
  await expect(bubbles).toHaveCount(5);
  await expect(bubbles.first()).toHaveAttribute("data-recent-dm", peers[0].pubkey);
  await expect(page.locator(`[data-rail-anchor="item:dm:${peers[0].pubkey}"]`)).toHaveCount(0);

  // Import the production writer in the running page, so its live invalidation
  // reaches the real conversation hook, rather than reloading into a new view.
  await page.evaluate(async (value) => {
    await import("/e2e/screenshotSeed.ts");
    await window.__armadaSeed!(value);
  }, { self: me.pubkey, profiles: [], messages: [message(peers[3], peers[3], now - 10, "New incoming message")] });
  await expect(bubbles.first()).toHaveAttribute("data-recent-dm", peers[3].pubkey);
  await page.evaluate((value) => window.__armadaSeed!(value), {
    self: me.pubkey, profiles: [], messages: [message(peers[1], me, now - 1, "New outgoing message")],
  });
  await expect(bubbles.first()).toHaveAttribute("data-recent-dm", peers[1].pubkey);
  await expect(bubbles).toHaveCount(5);
  await page.screenshot({ path: testInfo.outputPath("desktop.png") });

  await page.goto("/settings#dms");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("combobox", { name: "Conversations to show" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("narrow.png") });
});
