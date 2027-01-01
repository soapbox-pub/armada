import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

// The owner of a community the Discord bridge portal imported before it asked
// owners to sign its details: the sidebar offers Verify invites, which signs
// them with the owner's own signer and hands them to the portal to publish
// (CORD-05 §1). The portal is stubbed at its API; the community is real, its
// details signed by an operator key the owner granted Admin.
//
//   ARMADA_E2E_SINGLE_PROCESS=1 npx playwright test e2e/verify-invites.spec.ts
//
// With VERIFY_INVITES_SHOTS=<dir>, each step is captured there as a PNG.

const now = Math.floor(Date.now() / 1000);
const PORTAL = "https://bridge.armada.invalid";
const SHOTS = process.env.VERIFY_INVITES_SHOTS;

async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

/** Every relay socket answered here: an EOSE for each REQ, an OK for each EVENT. */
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

const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0" stop-color="#5865f2"/><stop offset="1" stop-color="#2b2f7a"/></linearGradient></defs><rect width="120" height="120" fill="url(#g)"/>' +
  '<path d="M34 76 L60 34 L86 76 Z" fill="#fff" opacity="0.9"/></svg>';

test.use({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });

test("the owner signs an imported community's details from the sidebar, and its invites verify", async ({ page }) => {
  test.setTimeout(180_000);
  const me = makePerson("rowan", "", 210);
  const operator = makePerson("Discord Bridge", "", 236);
  const sam = makePerson("sam", "", 30);
  let communityId = "";
  let head = { version: "0", hash: "", content: "" };
  const delivered: unknown[] = [];
  let connected = false;

  await offline(page);
  await page.context().addInitScript((portal) => {
    (window as unknown as { ENV?: Record<string, string> }).ENV = { BRIDGE_PORTAL_URL: portal };
  }, PORTAL);
  await page.context().route(`${PORTAL}/**`, async (route) => {
    const request = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/discord") return route.fulfill({ contentType: "text/html", body: "Discord" });
    if (path === "/api/auth/claim") return route.fulfill({ headers, json: connected ? { token: "session" } : { pending: true } });
    if (path === "/api/imports/anchors-owed") {
      return route.fulfill({ headers, json: { imports: [{ importId: "imp", communityName: "Lynch Park", communityId }] } });
    }
    if (path === "/api/imports/imp/anchor") {
      const body = request.postDataJSON() as { signed?: unknown };
      if (!body.signed) {
        // As the portal builds it: the owner's copy of the details, one version on, citing their head.
        const ev = String(BigInt(head.version) + 1n);
        const rumor = { pubkey: me.pubkey, created_at: now, kind: 3308, tags: [["vsk", "0"], ["eid", communityId], ["ev", ev], ["ep", head.hash]], content: head.content };
        return route.fulfill({ headers, json: { template: { kind: 20014, content: JSON.stringify(rumor), tags: [], created_at: now } } });
      }
      delivered.push(body.signed);
      return route.fulfill({ headers, json: { anchored: true } });
    }
    return route.fulfill({ status: 404, headers, json: { error: "not found" } });
  });
  await loginAs(page, me);

  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, operator, sam], now - 86400), messages: [] });
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [
      {
        name: "Lynch Park",
        description: "imported from Discord",
        iconSvg: ICON,
        channels: [{ name: "general", category: "Talk" }, { name: "mods", category: "Talk" }, { name: "news" }],
        metadataBy: Buffer.from(operator.sk).toString("hex"),
        messages: [
          { channel: 0, author: sam.pubkey, agoSec: 900, content: "did the import keep the old pins?" },
          { channel: 0, author: me.pubkey, agoSec: 600, content: "yep, and the roles came over too" },
          { channel: 0, author: sam.pubkey, agoSec: 120, content: "nice. sending the invite to the rest now" },
        ],
      },
    ],
  });
  communityId = seeded.communities[0].communityId;
  head = seeded.communities[0].metadataHead;
  await page.goto(`/c/${communityId}/${seeded.communities[0].channelIds[0]}`);

  const verify = page.getByRole("button", { name: "Verify invites" });
  await settle(page, () => verify.isVisible().catch(() => false));
  await expect(verify).toBeVisible();
  await page.waitForTimeout(1500);
  await shoot(page, "1-banner");

  await verify.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(400);
  await shoot(page, "2-dialog");

  // The portal doesn't know them yet: Discord's sign-in opens, and can be given up.
  const code = dialog.getByText(/^[0-9A-F]{4}$/);
  await dialog.getByRole("button", { name: "Sign" }).click();
  await expect(code).toBeVisible();
  await shoot(page, "3-signing-in");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Couldn't verify invites")).toHaveCount(0);

  await verify.click();
  await dialog.getByRole("button", { name: "Sign" }).click();
  await expect(code).toBeVisible();
  connected = true;
  await expect(page.getByText("Invites verified").first()).toBeVisible();
  await expect(verify).toHaveCount(0);
  await page.waitForTimeout(400);
  await shoot(page, "4-done");
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toMatchObject({ kind: 20014, pubkey: me.pubkey });
});
