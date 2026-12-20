import { devices, expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

import type { ScriptedMessage } from "./concordSeed";

// On a phone: a tap outside an open menu only closes it (it must not also open
// the channel row beneath), and picking an emoji from the composer's picker
// leaves the field unfocused, so the soft keyboard doesn't rise over the picker.
//
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/mobile-taps.spec.ts --workers=1

const now = Math.floor(Date.now() / 1000);

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType, ...phone } = devices["Pixel 7"];
test.use(phone);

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

function touch(cdp: CDPSession, type: "touchStart" | "touchEnd", points: Array<[number, number]>) {
  return cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
}

async function tap(cdp: CDPSession, target: Locator) {
  const box = (await target.boundingBox())!;
  const point: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  await touch(cdp, "touchStart", [point]);
  await touch(cdp, "touchEnd", []);
}

async function boot(page: Page) {
  const me = makePerson("viewer", "", 286);
  const ana = makePerson("ana", "", 20);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana], now - 86400), messages: [] });
  const messages: ScriptedMessage[] = [
    { channel: 0, author: ana.pubkey, agoSec: 600, content: "hello in general" },
    { channel: 1, author: ana.pubkey, agoSec: 500, content: "hello in second" },
    { channel: 2, author: ana.pubkey, agoSec: 400, content: "hello in third" },
  ];
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{ name: "Taps", channels: [{ name: "general" }, { name: "second" }, { name: "third" }, { name: "fourth" }, { name: "fifth" }], messages }],
  });
  return seeded.communities[0];
}

test("a tap on a channel row outside the open account menu only closes the menu", async ({ page }) => {
  test.setTimeout(120_000);
  const { communityId, channelIds } = await boot(page);
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("hello in general").isVisible().catch(() => false));
  const cdp = await page.context().newCDPSession(page);
  // Back to the channel list, as on the phone in the screenshot.
  await tap(cdp, page.getByRole("button", { name: /back/i }).first());
  const row = page.getByRole("button", { name: "fifth", exact: true }).first();
  await settle(page, () => row.isVisible().catch(() => false));

  const trigger = page.getByRole("button", { name: /viewer/ }).last();
  await tap(cdp, trigger);
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const urlBefore = page.url();
  const rowBox = (await row.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(rowBox.y + rowBox.height <= menuBox.y || rowBox.y >= menuBox.y + menuBox.height, "row must be outside the menu").toBe(true);

  await tap(cdp, row);
  await page.waitForTimeout(800);
  await expect(menu).toBeHidden();
  expect(page.url(), "the tap that closed the menu also opened the channel").toBe(urlBefore);
});

test("picking an emoji from the composer's picker does not raise the keyboard", async ({ page }) => {
  test.setTimeout(120_000);
  const { communityId, channelIds } = await boot(page);
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("hello in general").isVisible().catch(() => false));
  const cdp = await page.context().newCDPSession(page);
  const field = page.getByRole("textbox", { name: /Message/ });
  await expect(field).toBeVisible();
  // Keyboard down: nothing focused.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  await tap(cdp, page.getByRole("button", { name: "Emoji" }).first());
  await expect(page.locator("em-emoji-picker").first()).toBeVisible();
  await page.waitForTimeout(1500);

  // Two picks, so the caret the unfocused field can't hold is kept in order.
  const emojis = page.locator("button[aria-label]").filter({ hasText: /\p{Extended_Pictographic}/u });
  const first = (await emojis.nth(0).innerText()).trim();
  const second = (await emojis.nth(1).innerText()).trim();
  await tap(cdp, emojis.nth(0));
  await page.waitForTimeout(500);
  await tap(cdp, emojis.nth(1));
  await page.waitForTimeout(800);
  const after = await page.evaluate(() => ({
    focused: document.activeElement?.tagName + "|" + (document.activeElement?.getAttribute("aria-label") ?? ""),
    value: (document.querySelector("textarea") as HTMLTextAreaElement | null)?.value,
  }));
  expect(after.value, "both emoji were inserted, in order").toBe(first + second);
  expect(after.focused.startsWith("TEXTAREA"), "the field took focus, which raises the soft keyboard on a phone").toBe(false);
});
