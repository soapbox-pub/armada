import { createHash } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

// Community emoji (CORD-04 §11) in the routed app: a community the viewer owns,
// its Emoji Set shown in messages, reactions, the picker and Community settings ›
// Emoji; then emoji uploaded, renamed and removed through that page against a
// Blossom stub, and the new list read back after a reload.
//
//   ARMADA_E2E_SINGLE_PROCESS=1 COMMUNITY_EMOJI_SHOTS=<dir> npx playwright test e2e/community-emoji.spec.ts
//
// Offline: every relay is answered here, taking every EVENT and serving nothing.

const SHOTS = process.env.COMMUNITY_EMOJI_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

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

/** A Blossom server (BUD-02) holding what it is sent, so the app can read it back. */
async function blossom(page: Page): Promise<Map<string, Buffer>> {
  const blobs = new Map<string, Buffer>();
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type, x-sha-256",
    "access-control-allow-methods": "GET, HEAD, PUT, OPTIONS",
  };
  await page.addInitScript(() => {
    (window as unknown as { ENV: Record<string, string> }).ENV = { BLOSSOM_SERVERS: "https://blossom.test/" };
  });
  await page.context().route("https://blossom.test/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (path === "/upload") {
      if (req.method() === "HEAD") return route.fulfill({ status: 200, headers: cors });
      const body = req.postDataBuffer() ?? Buffer.alloc(0);
      const sha256 = createHash("sha256").update(body).digest("hex");
      blobs.set(sha256, body);
      return route.fulfill({
        status: 200,
        headers: { ...cors, "content-type": "application/json" },
        body: JSON.stringify({ url: `https://blossom.test/${sha256}`, sha256, size: body.length, type: "application/octet-stream", uploaded: Math.floor(Date.now() / 1000) }),
      });
    }
    const blob = blobs.get(path.slice(1).split(".")[0]);
    return blob
      ? route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/octet-stream" }, body: blob })
      : route.fulfill({ status: 404, headers: cors });
  });
  return blobs;
}

const face = (fill: string, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="34" r="26" fill="${fill}"/><circle cx="23" cy="30" r="4" fill="#2b1d0e"/><circle cx="41" cy="30" r="4" fill="#2b1d0e"/><path d="M20 42 Q32 52 44 42" stroke="#2b1d0e" stroke-width="4" fill="none" stroke-linecap="round"/>${extra}</svg>`;
const badge = (fill: string, text: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="2" y="14" width="60" height="36" rx="9" fill="${fill}"/><text x="32" y="39" font-family="Arial, sans-serif" font-weight="800" font-size="${text.length > 3 ? 17 : 20}" fill="#fff" text-anchor="middle">${text}</text></svg>`;

const EMOJI = [
  { shortcode: "blob_happy", svg: face("#ffcd3c") },
  {
    shortcode: "party-blob",
    svg: face("#ffcd3c", `<path d="M22 12 L34 -2 L40 14 Z" transform="translate(0 6)" fill="#e0418f"/><circle cx="10" cy="14" r="3" fill="#3cc1ff"/><circle cx="54" cy="12" r="3" fill="#7be04a"/><circle cx="56" cy="26" r="2.5" fill="#e0418f"/>`),
  },
  { shortcode: "heart_glow", svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 56 C8 40 4 26 12 16 C20 7 30 11 32 19 C34 11 44 7 52 16 C60 26 56 40 32 56 Z" fill="#ff4f7b"/><ellipse cx="20" cy="22" rx="5" ry="3" fill="#fff" opacity=".7"/></svg>` },
  { shortcode: "lgtm", svg: badge("#1f9d55", "LGTM") },
  { shortcode: "ship-it", svg: badge("#2f6fed", "SHIP") },
  { shortcode: "coffee", svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M12 24 H46 V44 Q46 54 36 54 H22 Q12 54 12 44 Z" fill="#8b5a3c"/><path d="M46 28 Q58 28 56 38 Q54 46 46 44" stroke="#8b5a3c" stroke-width="5" fill="none"/><path d="M22 8 Q18 14 22 18 M32 6 Q28 12 32 18" stroke="#c9b8aa" stroke-width="3" fill="none" stroke-linecap="round"/></svg>` },
  { shortcode: "cat_wave", svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M10 14 L22 26 L42 26 L54 14 L54 44 Q54 58 32 58 Q10 58 10 44 Z" fill="#f29b38"/><circle cx="24" cy="38" r="3.5" fill="#2b1d0e"/><circle cx="40" cy="38" r="3.5" fill="#2b1d0e"/><path d="M28 46 Q32 50 36 46" stroke="#2b1d0e" stroke-width="3" fill="none"/></svg>` },
];

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#3d2a73"/><circle cx="24" cy="30" r="9" fill="#ffe08a"/><circle cx="40" cy="30" r="9" fill="#ffe08a"/><circle cx="24" cy="30" r="4" fill="#3d2a73"/><circle cx="40" cy="30" r="4" fill="#3d2a73"/><path d="M28 44 L32 50 L36 44 Z" fill="#f2a93b"/></svg>`;

async function seedWorld(page: Page) {
  const me = makePerson("rowan", "", 210);
  const sam = makePerson("sam", "", 30);
  const june = makePerson("june", "", 140);
  await offline(page);
  await blossom(page);
  await loginAs(page, me);

  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  const now = Math.floor(Date.now() / 1000);
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, sam, june], now - 86400), messages: [] });

  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const { communities } = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{
      name: "Night Owls",
      iconSvg: ICON,
      channels: [{ name: "general" }, { name: "design" }],
      roles: [{ name: "Mods", color: "#7c5cff", members: [sam.pubkey], hoist: true }],
      emoji: EMOJI,
      messages: [
        { channel: 0, author: sam.pubkey, agoSec: 900, content: "morning all :coffee:", emoji: ["coffee"] },
        { key: "build", channel: 0, author: june.pubkey, agoSec: 840, content: "the new build is up, go poke at it :party-blob:", emoji: ["party-blob"] },
        { channel: 0, author: me.pubkey, agoSec: 780, content: "looked it over :lgtm: :ship-it:", emoji: ["lgtm", "ship-it"] },
        { channel: 0, author: sam.pubkey, agoSec: 760, kind: 7, target: "build", content: ":heart_glow:", emoji: ["heart_glow"] },
        { channel: 0, author: me.pubkey, agoSec: 750, kind: 7, target: "build", content: ":heart_glow:", emoji: ["heart_glow"] },
        { channel: 0, author: june.pubkey, agoSec: 700, content: ":cat_wave:", emoji: ["cat_wave"] },
      ],
    }],
  });
  return { me, communityId: communities[0].communityId, channelId: communities[0].channelIds[0] };
}

/** A real PNG drawn in the page, the way a picked file arrives. */
async function drawnPng(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d")!;
    g.fillStyle = "#ffcd3c";
    g.beginPath();
    g.arc(128, 128, 110, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#2b1d0e";
    g.font = "bold 120px Arial";
    g.textAlign = "center";
    g.fillText("👍", 128, 170);
    return c.toDataURL("image/png");
  });
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

test.use({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });

test("an Emoji Set shows in messages, reactions and the picker, and is edited from Community settings", async ({ page }) => {
  test.setTimeout(240_000);
  const { communityId, channelId } = await seedWorld(page);

  // Messages and reactions: each emoji decrypted from its own tags, never shown as an attachment.
  await page.goto(`/c/${communityId}/${channelId}`);
  await settle(page, () => page.getByText("the new build is up").isVisible().catch(() => false));
  for (const code of ["coffee", "party-blob", "lgtm", "ship-it", "cat_wave", "heart_glow"]) {
    await expect(page.locator(`img[alt=":${code}:"]`).first()).toHaveAttribute("src", /^blob:/, { timeout: 30_000 });
  }
  await expect(page.locator('img[alt=":lgtm:"]')).toHaveCount(1);
  await shot(page, "1-timeline");

  // The composer's picker: the community's own section, its images decrypted.
  await page.getByRole("button", { name: "Emoji / Stickers" }).click();
  await page.waitForTimeout(1500);
  await shot(page, "2-picker");
  await page.keyboard.press("Escape");

  // Community settings › Emoji.
  await page.goto(`/c/${communityId}/settings`);
  await settle(page, () => page.getByRole("button", { name: "Emoji" }).first().isVisible().catch(() => false));
  await page.getByRole("button", { name: "Emoji" }).first().click();
  await expect(page.getByLabel("Shortcode for :lgtm:")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(`${EMOJI.length} of 500`)).toBeVisible();
  await shot(page, "3-settings");

  // Upload through the page: resized, encrypted, uploaded, a new list published.
  await page.locator('input[type="file"][accept*="image/png"]').setInputFiles({ name: "thumbs_up.png", mimeType: "image/png", buffer: await drawnPng(page) });
  await expect(page.getByLabel("Shortcode for :thumbs_up:")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(`${EMOJI.length + 1} of 500`)).toBeVisible();

  // Rename and remove, each another edition built on the list just read.
  const field = page.getByLabel("Shortcode for :thumbs_up:");
  await field.fill("thumbsup");
  await field.press("Enter");
  await expect(page.getByLabel("Shortcode for :thumbsup:")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Remove :coffee:" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByLabel("Shortcode for :coffee:")).toHaveCount(0, { timeout: 30_000 });
  await shot(page, "4-settings-edited");

  // After a reload the list is read from the media server and decrypted, as any member reads it.
  await page.reload();
  await settle(page, () => page.getByRole("button", { name: "Emoji" }).first().isVisible().catch(() => false));
  await page.getByRole("button", { name: "Emoji" }).first().click();
  await expect(page.getByLabel("Shortcode for :thumbsup:")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Shortcode for :coffee:")).toHaveCount(0);
  await expect(page.getByText(`${EMOJI.length} of 500`)).toBeVisible();
  await expect(page.locator('img[alt=":thumbsup:"]')).toHaveAttribute("src", /^blob:/, { timeout: 30_000 });

  // The permission, offered in the role editor.
  await page.goto(`/c/${communityId}/roles`);
  await settle(page, () => page.getByText("Mods").first().isVisible().catch(() => false));
  await page.getByText("Mods").first().click();
  await expect(page.getByText("Manage emoji")).toBeVisible({ timeout: 30_000 });
  await page.getByText("Manage emoji").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot(page, "5-roles");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

  test("Community settings › Emoji", async ({ page }) => {
    test.setTimeout(180_000);
    const { communityId } = await seedWorld(page);
    await page.goto(`/c/${communityId}/settings`);
    await settle(page, () => page.getByRole("button", { name: "Emoji" }).first().isVisible().catch(() => false));
    await page.getByRole("button", { name: "Emoji" }).first().click();
    await expect(page.getByLabel("Shortcode for :lgtm:")).toBeVisible({ timeout: 30_000 });
    await shot(page, "6-phone-settings");
  });
});
