import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

import type { ScriptedMessage } from "./concordSeed";

// A search result for a thread reply opens the thread AT that reply, on the
// first tap after launch, with the channel's history not yet read.
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/search-thread-reply.spec.ts

const now = Math.floor(Date.now() / 1000);

async function offline(page: Page) {
  await page.context().routeWebSocket(/.*/, (ws) => {
    ws.onMessage((msg) => {
      if (typeof msg !== "string") return;
      try {
        const [verb, arg] = JSON.parse(msg) as [string, unknown];
        if (verb === "REQ") ws.send(JSON.stringify(["EOSE", arg]));
        if (verb === "EVENT") ws.send(JSON.stringify(["OK", (arg as { id: string }).id, true, ""]));
      } catch {
        // not a Nostr frame
      }
    });
  });
}

test.use({ viewport: { width: 1300, height: 800 } });

test("a search result inside a thread opens the thread at that reply", async ({ page }) => {
  test.setTimeout(180_000);
  const me = makePerson("viewer", "", 286);
  const ana = makePerson("ana", "", 20);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana], now - 86400 * 3), messages: [] });

  // The thread is in a channel not opened since launch.
  const messages: ScriptedMessage[] = [{ key: "root", channel: 1, author: ana.pubkey, agoSec: 7200, content: "thread root" }];
  for (let i = 0; i < 40; i++) {
    messages.push({
      channel: 1, kind: 1111, author: i % 2 ? ana.pubkey : me.pubkey, agoSec: 7000 - i * 60, target: "root",
      content: i === 3 ? "the needle reply" : `reply number ${i}`,
    });
  }
  for (let i = 0; i < 30; i++) {
    messages.push({ channel: 0, author: i % 2 ? ana.pubkey : me.pubkey, agoSec: (30 - i) * 120, content: `chatter ${i}` });
  }
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{ name: "S", channels: [{ name: "general" }, { name: "random" }], messages }],
  });
  const { communityId, channelIds } = seeded.communities[0];
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("chatter 29").isVisible().catch(() => false));

  await page.getByRole("button", { name: /search/i }).first().click();
  await page.getByPlaceholder(/Search all channels/i).fill("needle");
  const result = page.getByRole("button", { name: /Jump to this message/i }).filter({ hasText: "the needle reply" });
  await expect(result).toBeVisible({ timeout: 15_000 });
  await result.click();

  const target = page.locator("[data-event-id]").filter({ hasText: "the needle reply" });
  await expect(target).toBeInViewport({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/t\/[0-9a-f]{64}\/m\/[0-9a-f]{64}/);
  await page.waitForTimeout(1500);
  await expect(target).toBeInViewport();
  await page.screenshot({ path: process.env.SHOT ?? "/tmp/search-thread.png" });
});
