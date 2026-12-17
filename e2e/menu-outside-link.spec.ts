import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

import type { ScriptedMessage } from "./concordSeed";

// Issue d503983b: with a message's right-click menu open, a click OUTSIDE the
// menu that lands on a link preview card must only close the menu, not open
// the link in a new tab.
//
//   ARMADA_E2E_SINGLE_PROCESS=1 npx playwright test e2e/menu-outside-link.spec.ts

const now = Math.floor(Date.now() / 1000);
const LINK = "https://example.org/kloak";
// 1x1 PNG, served for the card's thumbnail.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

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
  // The card's preview, as the link-preview service would answer it.
  await page.context().route(/link-preview/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        type: "link",
        title: "Kloak",
        provider_name: "Kloak",
        url: LINK,
        thumbnail_url: "https://example.org/thumb.png",
        thumbnail_width: 400,
        thumbnail_height: 400,
      }),
    }),
  );
  await page.context().route("https://example.org/thumb.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PNG }),
  );
  // Anything that does reach example.org (the opened tab) gets a blank page.
  await page.context().route(/example\.org\/kloak/, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>opened</title>" }),
  );
}

async function bootChannel(page: Page) {
  const me = makePerson("viewer", "", 286);
  const ana = makePerson("ana", "", 20);
  await offline(page);
  await loginAs(page, me);

  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), {
    self: me.pubkey,
    profiles: profilesOf([me, ana], now - 86400),
    messages: [],
  });

  const messages: ScriptedMessage[] = [
    { channel: 0, author: ana.pubkey, agoSec: 600, content: "before" },
    { channel: 0, author: ana.pubkey, agoSec: 300, content: `Noticias ${LINK}` },
  ];
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{ name: "Links", channels: [{ name: "general" }], messages }],
  });
  const { communityId, channelIds } = seeded.communities[0];
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("Kloak", { exact: true }).first().isVisible().catch(() => false));
}

test.use({ viewport: { width: 1200, height: 800 } });

for (const where of ["text", "image"] as const) {
  test(`an outside click on a link card (${where}) only closes the message menu`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await bootChannel(page);

    const card = page.locator("div.group.relative", { has: page.locator(`a[href="${LINK}"]`) }).first();
    await expect(card).toBeVisible();

    await page.getByText("Noticias", { exact: false }).first().click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();

    const tabs: string[] = [];
    context.on("page", (p) => tabs.push(p.url()));

    // A point on the card that the menu does not cover.
    const target = where === "image" ? card.locator("img").last() : card.getByText("Kloak", { exact: true }).last();
    const box = (await target.boundingBox())!;
    const menuBox = (await menu.boundingBox())!;
    let x = box.x + 4;
    const y = box.y + box.height / 2;
    if (x >= menuBox.x && x <= menuBox.x + menuBox.width) x = box.x + box.width - 4;
    await page.mouse.click(x, y);

    await expect(menu).toBeHidden();
    await page.waitForTimeout(800);
    expect(tabs, "no tab may open").toEqual([]);
    await expect(page.locator('[role="dialog"]'), "no lightbox may open").toHaveCount(0);

    // Only that one click is swallowed: the next one on the card works as usual.
    await page.mouse.click(x, y);
    if (where === "text") await expect.poll(() => tabs).toEqual([LINK]);
    else await expect(page.locator('[role="dialog"]')).toHaveCount(1);
  });
}
