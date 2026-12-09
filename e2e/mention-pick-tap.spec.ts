import { devices, expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

// Picking a member from the @ list on a touch screen inserts the mention and
// nothing else: the tap's trailing click must not open an image that lay
// beneath the list once it closed.
//
//   ARMADA_E2E_SINGLE_PROCESS=1 npx playwright test e2e/mention-pick-tap.spec.ts

const now = Math.floor(Date.now() / 1000);

const IMAGE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000" viewBox="0 0 800 1000">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f46e5"/><stop offset="1" stop-color="#db2777"/></linearGradient></defs>'
  + '<rect width="800" height="1000" fill="url(#g)"/></svg>';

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

test("tapping a member in the @ list does not open the image under it", async ({ page }) => {
  test.setTimeout(120_000);
  const me = makePerson("viewer", "", 286);
  const peers = ["ana", "andre", "anouk", "anton", "anya", "anika"].map((n, i) => makePerson(n, "", i * 50));
  await offline(page);
  await page.route("https://img.test/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: IMAGE_SVG }));
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ...peers], now - 86400), messages: [] });
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{
      name: "M",
      channels: [{ name: "general" }],
      messages: [
        ...peers.map((p, i) => ({ channel: 0, author: p.pubkey, agoSec: 300 - i * 30, content: `hi from ${i}` })),
        // Own media loads without a tap-to-load gate.
        { channel: 0, author: me.pubkey, agoSec: 60, content: "https://img.test/tall.svg" },
      ],
    }],
  });
  const { communityId, channelIds } = seeded.communities[0];
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  const image = page.locator("[data-event-id] img[src*='img.test']").last();
  await settle(page, () => image.isVisible().catch(() => false));

  const field = page.getByRole("textbox").last();
  await field.tap();
  await page.keyboard.type("hey @an");
  await expect(page.locator("[data-mention-item]")).toHaveCount(peers.length);

  // Pick a row that sits over the image, so the tap could reach it.
  const box = (await image.boundingBox())!;
  const rows = page.locator("[data-mention-item]");
  let pick: { x: number; y: number; name: string } | undefined;
  for (let i = 0; i < peers.length && !pick; i++) {
    const r = (await rows.nth(i).boundingBox())!;
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    if (x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height) {
      pick = { x, y, name: (await rows.nth(i).locator(".font-semibold").first().textContent())!.trim() };
    }
  }
  expect(pick).toBeDefined();
  const { x, y, name } = pick!;

  await page.touchscreen.tap(x, y);
  await expect(field).toHaveValue(`hey @${name} `);
  await page.waitForTimeout(500);
  await expect(page.locator("[role='dialog'][aria-modal='true']")).toHaveCount(0);
});
