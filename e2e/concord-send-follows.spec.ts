import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

import type { ScriptedMessage } from "./concordSeed";

// A message sent in a Concord channel is shown to its sender at once, wherever
// they were reading: scrolled up through history, or in the detached run a jump
// to an old message opens, whose span ends above anything sent now.
//
//   ARMADA_E2E_SINGLE_PROCESS=1 npx playwright test e2e/concord-send-follows.spec.ts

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

async function openSeededChannel(page: Page) {
  const me = makePerson("viewer", "", 286);
  const ana = makePerson("ana", "", 20);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana], now - 86400 * 3), messages: [] });

  const count = 400;
  const messages: ScriptedMessage[] = Array.from({ length: count }, (_, i) => ({
    key: `m${i}`,
    channel: 0,
    author: i % 2 ? ana.pubkey : me.pubkey,
    agoSec: (count - i) * 120 + 60,
    content: `message number ${i}`,
  }));
  messages.push({ channel: 0, author: ana.pubkey, agoSec: 30, content: "replying to an old one", quote: "m12" });
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{ name: "M", channels: [{ name: "general" }], messages }],
  });
  const { communityId, channelIds } = seeded.communities[0];
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("replying to an old one").isVisible().catch(() => false));
}

async function sendAndExpectShown(page: Page, text: string) {
  await page.locator("main textarea").click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-event-id]").filter({ hasText: text })).toBeInViewport({ timeout: 10_000 });
}

test.use({ viewport: { width: 1200, height: 800 } });

test("a message sent while scrolled up through history is brought into view", async ({ page }) => {
  test.setTimeout(180_000);
  await openSeededChannel(page);
  await page.getByText("replying to an old one").hover();
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(500);
  await expect(page.getByText("replying to an old one")).not.toBeInViewport();
  await sendAndExpectShown(page, "sent from up the history");
});

test("a message sent from a jump to an old message leaves its detached run for the present", async ({ page }) => {
  test.setTimeout(180_000);
  await openSeededChannel(page);
  const reply = page.locator("[data-event-id]").filter({ hasText: "replying to an old one" });
  await reply.getByText("message number 12").first().click();
  await expect(page.locator("[data-event-id]").filter({ hasText: /^(?!.*replying).*message number 12(?!\d)/ })).toBeInViewport();
  await sendAndExpectShown(page, "sent from an old jump");
});
