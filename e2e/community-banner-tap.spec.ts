import { devices, expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

// On a phone the community banner fills the header band, which is also the
// community menu's button: a tap on the title row opens the menu, a tap higher
// up on the banner opens it full size, and closing that viewer leaves the menu
// as it was.
//
//   ARMADA_E2E_SINGLE_PROCESS=1 npx playwright test e2e/community-banner-tap.spec.ts

const now = Math.floor(Date.now() / 1000);

const BANNER_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0ea5e9"/><stop offset="1" stop-color="#9333ea"/></linearGradient></defs>'
  + '<rect width="1200" height="400" fill="url(#g)"/></svg>';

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

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType, ...phone } = devices["Pixel 7"];
test.use(phone);

test("the banner and the community menu each answer their own taps", async ({ page }) => {
  test.setTimeout(120_000);
  const me = makePerson("viewer", "", 286);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me], now - 86400), messages: [] });
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{
      name: "Banner Bay",
      bannerSvg: BANNER_SVG,
      channels: [{ name: "general" }],
      messages: [{ channel: 0, author: me.pubkey, agoSec: 60, content: "hello" }],
    }],
  });
  await page.goto(`/c/${seeded.communities[0].communityId}`);

  const menu = page.getByRole("button", { name: "Community menu" }).first();
  const banner = page.getByRole("button", { name: "View banner" }).first();
  await settle(page, () => banner.isVisible().catch(() => false));
  const lightbox = page.locator("[role='dialog'][aria-modal='true']");

  // A near miss: on the title row, just above and left of the chevron.
  const row = (await menu.boundingBox())!;
  await page.touchscreen.tap(row.x + row.width - 40, row.y + row.height - 40);
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(lightbox).toHaveCount(0);

  // The banner above the title row opens full size and leaves the menu alone.
  await page.touchscreen.tap(row.x + row.width / 2, row.y + 12);
  await expect(lightbox).toHaveCount(1);
  await expect(menu).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Close" }).last().tap();
  await expect(lightbox).toHaveCount(0);
  await expect(menu).toHaveAttribute("aria-expanded", "true");

  // Tapping the backdrop closes it the same way.
  await page.touchscreen.tap(row.x + row.width / 2, row.y + 12);
  await expect(lightbox).toHaveCount(1);
  await page.touchscreen.tap(20, page.viewportSize()!.height - 20);
  await expect(lightbox).toHaveCount(0);
  await expect(menu).toHaveAttribute("aria-expanded", "true");
});
