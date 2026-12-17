import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, settle } from "./screenshotWorld";

// A staff tier changed from Manage community › Members asks first, as the member
// menu's tier moves do.
//
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/member-tier-moves.spec.ts
//
// Offline: every relay is answered here, taking every EVENT and serving nothing.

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

test.use({ viewport: { width: 1280, height: 800 } });

test("the owner makes an admin from the Members pane, behind a confirm", async ({ page }) => {
  test.setTimeout(180_000);
  const me = makePerson("owner", "", 286);
  const other = makePerson("member", "", 120);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcord));
  const { communityId, channelIds } = await page.evaluate((p) => window.__armadaSeedConcord!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    others: [other.pubkey],
    channelSizes: [3],
    lines: ["hello"],
    ranked: true,
  });
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("hello (#0)").isVisible().catch(() => false));

  await page.goto(`/c/${communityId}/members`);
  await settle(page, () => page.getByText("Select all shown").isVisible().catch(() => false));
  await page.getByRole("main").locator("li").filter({ hasNotText: "(you)" }).click();
  await page.getByRole("button", { name: "Make admin" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText("Only the owner can remove an admin.")).toBeVisible();
  await confirm.getByRole("button", { name: "Make admin" }).click();
  await expect(page.getByText("Made admin").first()).toBeVisible({ timeout: 30_000 });
});
