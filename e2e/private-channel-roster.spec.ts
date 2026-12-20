import { expect, test, type Page } from "@playwright/test";
import { finalizeEvent, generateSecretKey, getPublicKey, type NostrEvent } from "nostr-tools";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

// A private Buzz channel's member panel lists only who can read it, not community
// owners/admins outside it. The relay serves Buzz's own event shapes: kind 13534 `["member", pubkey, role]`, and the
// channel's 39000 (private, closed) / 39001 / 39002, all signed by the relay key.
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/private-channel-roster.spec.ts --workers=1

const now = Math.floor(Date.now() / 1000);
const HOST = "buzz.test";

type Filter = Record<string, unknown> & { ids?: string[]; kinds?: number[]; authors?: string[]; since?: number; until?: number; limit?: number };
const matches = (e: NostrEvent, f: Filter) =>
  (Object.entries(f).filter(([k]) => k.startsWith("#")) as Array<[string, string[]]>).every(([k, v]) => e.tags.some((t) => t[0] === k.slice(1) && v.includes(t[1]))) &&
  (!f.ids || f.ids.includes(e.id)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) &&
  (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until);

async function relay(page: Page, events: NostrEvent[], self: string) {
  await page.context().route(`https://${HOST}/**`, (r) =>
    r.fulfill({ contentType: "application/nostr+json", body: JSON.stringify({ name: "Buzz", self, pubkey: self, supported_nips: [1, 11, 29, 42, 43] }) }),
  );
  await page.context().routeWebSocket(/.*/, (ws) => {
    const ours = ws.url().includes(HOST);
    ws.onMessage((msg) => {
      if (typeof msg !== "string") return;
      try {
        const [verb, sub, ...filters] = JSON.parse(msg) as [string, string, ...Filter[]];
        if (verb === "REQ") {
          if (ours) {
            const out = new Map<string, NostrEvent>();
            for (const f of filters) {
              let evs = events.filter((e) => matches(e, f)).sort((a, b) => b.created_at - a.created_at);
              if (f.limit !== undefined) evs = evs.slice(0, f.limit);
              for (const e of evs) out.set(e.id, e);
            }
            for (const e of out.values()) ws.send(JSON.stringify(["EVENT", sub, e]));
          }
          ws.send(JSON.stringify(["EOSE", sub]));
        }
        if (verb === "EVENT") ws.send(JSON.stringify(["OK", (sub as unknown as { id: string }).id, true, ""]));
      } catch {
        // not a Nostr frame
      }
    });
  });
}

test.use({ viewport: { width: 1300, height: 800 } });

test("a private channel's member panel lists only who can read it", async ({ page }) => {
  test.setTimeout(180_000);
  const me = makePerson("derek", "", 286);
  const owner = makePerson("community-owner", "", 20);
  const admin = makePerson("community-admin", "", 200);
  const relaySk = generateSecretKey();
  const relayPk = getPublicKey(relaySk);
  const sign = (kind: number, tags: string[][]) => finalizeEvent({ kind, tags, content: "", created_at: now - 3600 }, relaySk);
  const events = [
    sign(39000, [["d", "welcome"], ["name", "welcome"], ["private"], ["closed"]]),
    sign(39001, [["d", "welcome"], ["p", me.pubkey, "admin"]]),
    sign(39002, [["d", "welcome"], ["p", me.pubkey]]),
    sign(13534, [["-"], ["member", owner.pubkey, "owner"], ["member", admin.pubkey, "admin"], ["member", me.pubkey, "member"]]),
  ];
  await relay(page, events, relayPk);
  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, owner, admin], now - 86400), messages: [] });

  await page.goto(`/s/${HOST}/welcome`);
  const heading = page.getByText(/^Admins\s*·\s*\d+$/i).first();
  await settle(page, () => heading.isVisible().catch(() => false));
  await page.waitForTimeout(4000);
  const panel = await page.locator("body").innerText();
  const listed = (name: string) => panel.includes(name);
  expect(listed("community-owner"), "a non-member community owner is listed").toBe(false);
  expect(listed("community-admin"), "a non-member community admin is listed").toBe(false);
  expect(listed("derek")).toBe(true);
});
