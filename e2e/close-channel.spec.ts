import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

// Closing the open channel (Esc, or the header's ✕) leaves the community on its
// channel list with no channel open, and the community reopens that way.
//
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/close-channel.spec.ts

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

async function boot(page: Page) {
  const me = makePerson("Sophia", "", 286);
  const ana = makePerson("ana", "", 20);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana], now - 86400), messages: [] });
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{
      name: "M",
      channels: [{ name: "general" }, { name: "random" }],
      messages: [{ channel: 0, author: ana.pubkey, agoSec: 60, content: "hello from general" }],
    }],
  });
  const { communityId, channelIds } = seeded.communities[0];
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("hello from general").isVisible().catch(() => false));
  return { communityId, channelIds };
}

const closedPane = (page: Page) => page.getByText("Select a channel to start chatting");

test.use({ viewport: { width: 1280, height: 800 } });

test("Esc closes the channel, and the community reopens with none open", async ({ page }) => {
  test.setTimeout(120_000);
  const { communityId } = await boot(page);

  // A draft in the composer keeps Esc for itself.
  const composer = page.getByRole("textbox", { name: "Message #general" });
  await composer.click();
  await composer.fill("half a thought");
  await page.keyboard.press("Escape");
  await expect(page.getByText("hello from general")).toBeVisible();
  await composer.fill("");

  await page.keyboard.press("Escape");
  await expect(closedPane(page)).toBeVisible();
  await expect(page.getByText("hello from general")).toBeHidden();
  expect(new URL(page.url()).pathname).toBe(`/c/${communityId}`);
  // The channel list stays.
  await expect(page.getByRole("link", { name: /random/ }).or(page.getByText("random")).first()).toBeVisible();

  await page.goto("/");
  await page.goto(`/c/${communityId}`);
  await expect(closedPane(page)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/c/${communityId}`);

  await page.getByText("general", { exact: true }).first().click();
  await expect(page.getByText("hello from general")).toBeVisible();
});

test("the header menu closes the channel", async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await expect(page.getByRole("button", { name: "Close channel" })).toHaveCount(0);
  await page.locator("header").getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Close channel" }).click();
  await expect(closedPane(page)).toBeVisible();
});
