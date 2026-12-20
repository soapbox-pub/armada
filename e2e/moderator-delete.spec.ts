import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

import type { ScriptedMessage } from "./concordSeed";

// A moderator's delete hides its target, old (outside the newest window) or recent, from
// the timeline and from search, though the store keeps the row (NIP-09 removes only own).
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/moderator-delete.spec.ts --workers=1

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

test.use({ viewport: { width: 1200, height: 800 } });

test("a moderator's delete hides an old message as well as a recent one", async ({ page }) => {
  test.setTimeout(240_000);
  const me = makePerson("owner", "", 286);
  const ana = makePerson("ana", "", 20);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana], now - 86400 * 3), messages: [] });

  const count = 300;
  const messages: ScriptedMessage[] = Array.from({ length: count }, (_, i) => ({
    key: `m${i}`, channel: 0, author: ana.pubkey, agoSec: (count - i) * 120 + 600, content: `message number ${i}`,
  }));
  // The owner (a moderator by definition) deletes ana's messages, today.
  messages.push({ channel: 0, kind: 5, author: me.pubkey, agoSec: 60, content: "", target: "m20" });
  messages.push({ channel: 0, kind: 5, author: me.pubkey, agoSec: 50, content: "", target: "m295" });
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{ name: "Mods", channels: [{ name: "general" }], messages }],
  });
  const { communityId, channelIds } = seeded.communities[0];
  const row = (n: number) => page.locator("[data-event-id]").filter({ hasText: new RegExp(`message number ${n}$`) });

  // Recent (control): in the first window with its delete.
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("message number 299").isVisible().catch(() => false));
  await expect(row(296)).toHaveCount(1);
  const recentShown = await row(295).count();

  // Old: scroll up, as a reader does, until its neighbours have loaded.
  const box = (await row(298).first().boundingBox())!;
  await page.mouse.move(box.x + 200, box.y);
  for (let i = 0; i < 150 && !(await row(19).first().isVisible().catch(() => false)); i++) {
    await page.mouse.wheel(0, -1200);
    await page.waitForTimeout(150);
  }
  await expect(row(21)).toHaveCount(1);
  await expect(row(19)).toHaveCount(1);
  await page.waitForTimeout(2000);
  const oldShown = await row(20).count();

  // Search reads the stored rows.
  await page.getByRole("button", { name: /search/i }).first().click();
  const box2 = page.getByPlaceholder(/Search all channels/i);
  for (const n of [20, 295, 21]) {
    await box2.fill(`"message number ${n}"`);
    await page.waitForTimeout(2500);
    const hits = await page.getByText(new RegExp(`^message number ${n}$`)).count();
    expect(hits, `search hits for message ${n}`).toBe(n === 21 ? 1 : 0);
  }
  expect(recentShown, "recent deleted message hidden").toBe(0);
  expect(oldShown, "old deleted message hidden").toBe(0);
});
