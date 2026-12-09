import { expect, test, type Frame, type Locator, type Page } from "@playwright/test";

// A tweet or Instagram post shows its link while the provider's frame loads. The
// link sits over the box the frame reserves rather than above it, so the frame
// reporting in moves nothing, and neither does a remount, which reserves the
// height the frame reported before. Instagram's box has a cut corner, which must
// not clip the link.
//
//   npx playwright test e2e/link-embed-loading.spec.ts

const TWEET = "https://x.com/someone/status/1234567890";
const INSTAGRAM = "https://www.instagram.com/p/C0abcdEFGhi/";

test.beforeEach(async ({ page }) => {
  // Stand-in provider pages: empty, so a frame reports in only when the test says.
  for (const provider of [/^https:\/\/platform\.twitter\.com\/embed\//, /^https:\/\/www\.instagram\.com\/p\//]) {
    await page.route(provider, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>frame</title>" }));
  }
  await page.goto("/e2e/linkEmbed.html");
  await page.waitForFunction(() => !!window.__linkEmbedHarness);
});

/** Mount the embed for `url`, and the frame once its stand-in page has loaded. */
async function mount(page: Page, url: string, title: string): Promise<Frame> {
  await page.evaluate((u) => window.__linkEmbedHarness!.mount(u), url);
  const iframe = page.getByTitle(title);
  await expect(iframe).toBeVisible();
  const frame = await (await iframe.elementHandle())!.contentFrame();
  await frame!.waitForLoadState();
  return frame!;
}

function unmount(page: Page): Promise<void> {
  return page.evaluate(() => window.__linkEmbedHarness!.unmount());
}

/** Height of the embed's box: the frame's container. */
function boxHeight(page: Page, title: string): Promise<number> {
  return page.getByTitle(title).evaluate((iframe) => iframe.parentElement!.getBoundingClientRect().height);
}

/** The link's first line takes a press at its very start (a cut corner clips hits too). */
async function expectPressable(link: Locator): Promise<void> {
  const hit = await link.evaluate((a) => {
    const line = a.getClientRects()[0];
    const el = document.elementFromPoint(line.left + 1, line.top + 1);
    return !!el && a.contains(el);
  });
  expect(hit).toBe(true);
}

test("a tweet's link sits over the box its frame reserves", async ({ page }) => {
  const link = page.getByRole("link", { name: TWEET });
  const resize = (height: number) => (frame: Frame) =>
    frame.evaluate((h) => parent.postMessage({ "twttr.embed": { method: "twttr.private.resize", params: [{ height: h }] } }, "*"), height);

  let frame = await mount(page, TWEET, "Tweet");
  await expect(link).toBeVisible();
  await expectPressable(link);
  expect(await boxHeight(page, "Tweet")).toBe(250);
  await resize(400)(frame);
  await expect(link).toBeHidden();
  expect(await boxHeight(page, "Tweet")).toBe(400);

  // A remount reserves the 400px reported above, with the link over it until the frame reports again.
  await unmount(page);
  frame = await mount(page, TWEET, "Tweet");
  await expect(link).toBeVisible();
  expect(await boxHeight(page, "Tweet")).toBe(400);
  await resize(400)(frame);
  await expect(link).toBeHidden();
  expect(await boxHeight(page, "Tweet")).toBe(400);
});

test("an Instagram post's link sits over its box, clear of the cut corner", async ({ page }) => {
  const title = "Instagram post";
  const link = page.getByRole("link", { name: INSTAGRAM });
  const measure = (height: number) => (frame: Frame) =>
    frame.evaluate((h) => parent.postMessage(JSON.stringify({ type: "MEASURE", details: { height: h } }), "*"), height);

  let frame = await mount(page, INSTAGRAM, title);
  await expect(link).toBeVisible();
  await expectPressable(link);
  expect(await boxHeight(page, title)).toBe(480);
  await measure(600)(frame);
  await expect(link).toBeHidden();
  expect(await boxHeight(page, title)).toBe(600);

  await unmount(page);
  frame = await mount(page, INSTAGRAM, title);
  await expect(link).toBeVisible();
  await expectPressable(link);
  expect(await boxHeight(page, title)).toBe(600);
  await measure(600)(frame);
  await expect(link).toBeHidden();
  expect(await boxHeight(page, title)).toBe(600);
});
