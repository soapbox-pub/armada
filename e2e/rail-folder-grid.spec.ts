import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, settle } from "./screenshotWorld";

// The rail's folder grid in a real browser: what is drawn on top, and where the grid
// is once the rail has scrolled under a drag, are layout, which jsdom doesn't do.
//
//   ARMADA_E2E_SINGLE_PROCESS=1 npx playwright test e2e/rail-folder-grid.spec.ts

const FOLDER = "Games";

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

/** 24 communities, nine of them (the fourth on) in a folder: a rail longer than the window. */
async function bootRail(page: Page) {
  const me = makePerson("Sophia", "", 286);
  await offline(page);
  await loginAs(page, me);
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: Array.from({ length: 24 }, (_, i) => ({ name: `Community ${i}`, channels: [{ name: "general" }], messages: [] })),
  });
  const ids = seeded.communities.map((c) => c.communityId);
  const members = ids.slice(3, 12).map((id) => `c2:${id}`);
  const railLayout = [
    ...ids.slice(0, 3).map((id) => ({ type: "item", key: `c2:${id}` })),
    { type: "folder", id: "games", name: FOLDER, keys: members },
    ...ids.slice(12).map((id) => ({ type: "item", key: `c2:${id}` })),
  ];
  const configKey = `armada:app-config:${me.pubkey}`;
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [configKey, JSON.stringify({ railLayout })] as const);
  await page.goto(`/c/${ids[0]}/${seeded.communities[0].channelIds[0]}`);
  await settle(page, () => page.getByRole("button", { name: FOLDER, exact: true }).isVisible().catch(() => false));
  const folderOrder = () =>
    page.evaluate((key) => {
      const config = JSON.parse(localStorage.getItem(key) ?? "{}") as { railLayout?: Array<{ type: string; keys?: string[] }> };
      return config.railLayout?.find((node) => node.type === "folder")?.keys ?? [];
    }, configKey);
  return { members, folderOrder };
}

const grid = (page: Page) => page.locator("[data-rail-grid]");
const tile = (page: Page, key: string) => grid(page).locator(`[data-rail-anchor="item:${key}"]`);

test("a member's name, hovered in the open grid, is drawn over the grid", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1200, height: 800 });
  await bootRail(page);
  await page.getByRole("button", { name: FOLDER, exact: true }).click();
  await expect(grid(page)).toBeVisible();

  // The first member, in the grid's first column: its tooltip opens to its right, over the grid.
  await grid(page).getByRole("link", { name: "Community 3", exact: true }).hover();
  const tip = page.locator(".rail-tooltip-content").filter({ hasText: "Community 3" });
  await expect(tip).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("member-tooltip.png") });
  const box = (await tip.boundingBox())!;
  const { drawn, layers } = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const tipEl = document.querySelector(".rail-tooltip-content")!;
    const gridEl = document.querySelector("[data-rail-grid]")!;
    const zOf = (e: Element) => getComputedStyle(e.closest("[data-radix-popper-content-wrapper]") ?? e).zIndex;
    return {
      drawn: el?.closest(".rail-tooltip-content") ? "tooltip" : el?.closest("[data-rail-grid], [role=dialog]") ? "grid" : el?.tagName ?? "nothing",
      layers: `tooltip z-index ${zOf(tipEl)} (pointer-events ${getComputedStyle(tipEl).pointerEvents}), grid z-index ${zOf(gridEl)}`,
    };
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  expect(drawn, `what is drawn at the middle of the member's tooltip; ${layers}`).toBe("tooltip");
});

test("a member dropped on the grid's first tile goes first, though the rail scrolled during the drag", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1200, height: 640 });
  const { members, folderOrder } = await bootRail(page);
  const nav = page.getByRole("navigation", { name: "Servers" });
  const folder = page.getByRole("button", { name: FOLDER, exact: true });

  // The rail scrolled down until the folder sits near its top, then the folder opened.
  await nav.evaluate((el, name) => {
    const button = el.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
    el.scrollTop = button.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 100;
  }, FOLDER);
  const scrolledFrom = await nav.evaluate((el) => el.scrollTop);
  expect(scrolledFrom).toBeGreaterThan(60);
  await folder.click();
  await expect(grid(page)).toBeVisible();
  expect(await folderOrder()).toEqual(members);

  // Pick up the middle member (row 2, column 2) with the mouse.
  const middle = (await tile(page, members[4]).boundingBox())!;
  await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2);
  await page.mouse.down();
  await page.mouse.move(middle.x + middle.width / 2 + 8, middle.y + middle.height / 2 + 8, { steps: 4 });
  // Up into the rail's top edge zone: the rail scrolls back up, and the grid moves down with its folder.
  const navBox = (await nav.boundingBox())!;
  await page.mouse.move(middle.x + middle.width / 2, navBox.y + 8, { steps: 6 });
  await expect.poll(() => nav.evaluate((el) => el.scrollTop), { timeout: 5_000 }).toBe(0);
  // Onto the first tile, where it is drawn now: its left half means "before it".
  const first = (await tile(page, members[0]).boundingBox())!;
  await page.mouse.move(first.x + first.width / 4, first.y + first.height / 2, { steps: 6 });
  await page.screenshot({ path: test.info().outputPath("before-drop.png") });
  await page.mouse.up();

  await expect
    .poll(folderOrder, { message: `the rail scrolled ${scrolledFrom}px during the drag` })
    .toEqual([members[4], ...members.filter((_, i) => i !== 4)]);
});
