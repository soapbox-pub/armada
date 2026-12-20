import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { NostrEvent } from "nostr-tools";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

import type { ScriptedMessage } from "./concordSeed";

// A reader scrolled up in a thread stays put when someone's reply arrives (tab B posts,
// the in-test relay delivers it live to tab A), and follows their own reply down.
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/thread-follow.spec.ts --workers=1

const now = Math.floor(Date.now() / 1000);
type Filter = Record<string, unknown> & { ids?: string[]; kinds?: number[]; authors?: string[]; since?: number; until?: number; limit?: number };
const matches = (e: NostrEvent, f: Filter) =>
  (Object.entries(f).filter(([k]) => k.startsWith("#")) as Array<[string, string[]]>).every(([k, v]) => e.tags.some((t) => t[0] === k.slice(1) && v.includes(t[1]))) &&
  (!f.ids || f.ids.includes(e.id)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) &&
  (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until);

test.use({ viewport: { width: 1300, height: 800 } });

test("a new reply doesn't move a reader who scrolled up in the thread", async ({ context }) => {
  test.setTimeout(240_000);
  const events: NostrEvent[] = [];
  const subs = new Map<string, { ws: WebSocketRoute; sub: string; filters: Filter[] }>();
  let n = 0;
  await context.routeWebSocket(/.*/, (ws) => {
    const conn = ++n;
    ws.onMessage((msg) => {
      if (typeof msg !== "string") return;
      try {
        const [verb, sub, ...filters] = JSON.parse(msg) as [string, string, ...Filter[]];
        if (verb === "REQ") {
          for (const f of filters) {
            let evs = events.filter((e) => matches(e, f)).sort((a, b) => b.created_at - a.created_at);
            if (f.limit !== undefined) evs = evs.slice(0, f.limit);
            for (const e of evs) ws.send(JSON.stringify(["EVENT", sub, e]));
          }
          ws.send(JSON.stringify(["EOSE", sub]));
          subs.set(`${conn}|${sub}`, { ws, sub, filters });
        }
        if (verb === "CLOSE") subs.delete(`${conn}|${sub}`);
        if (verb === "EVENT") {
          const e = sub as unknown as NostrEvent;
          events.push(e);
          ws.send(JSON.stringify(["OK", e.id, true, ""]));
          for (const s of subs.values()) if (s.ws !== ws && s.filters.some((f) => matches(e, f))) s.ws.send(JSON.stringify(["EVENT", s.sub, e]));
        }
      } catch {
        // not a Nostr frame
      }
    });
  });

  const me = makePerson("viewer", "", 286);
  const ana = makePerson("ana", "", 20);
  const a = await context.newPage();
  await loginAs(a, me);
  await a.goto("/e2e/screenshotSeed.html");
  await a.waitForFunction(() => Boolean(window.__armadaSeed));
  await a.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana], now - 86400), messages: [] });
  const messages: ScriptedMessage[] = [{ key: "root", channel: 0, author: ana.pubkey, agoSec: 7200, content: "thread root" }];
  for (let i = 0; i < 40; i++) messages.push({ channel: 0, kind: 1111, author: i % 2 ? ana.pubkey : me.pubkey, agoSec: 7000 - i * 60, content: `reply number ${i}`, target: "root" });
  await a.goto("/e2e/concordSeed.html");
  await a.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await a.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(me.sk).toString("hex"),
    communities: [{ name: "T", channels: [{ name: "general" }], messages }],
  });
  const { communityId, channelIds, ids } = seeded.communities[0];
  const threadUrl = `/c/${communityId}/${channelIds[0]}/t/${ids.root}`;

  await a.goto(threadUrl);
  await settle(a, () => a.getByText("reply number 39").isVisible().catch(() => false));
  await a.waitForTimeout(3000);
  // Tab A: scroll the thread panel up to read earlier replies.
  const scroller = a.locator("[data-event-id]").filter({ hasText: "reply number 39" }).first();
  const box = (await scroller.boundingBox())!;
  await a.mouse.move(box.x + 50, box.y);
  for (let i = 0; i < 6; i++) { await a.mouse.wheel(0, -500); await a.waitForTimeout(150); }
  await a.waitForTimeout(1000);
  const topBefore = await a.evaluate(() => {
    const row = [...document.querySelectorAll("[data-event-id]")].find((r) => r.textContent?.includes("reply number 39"));
    let el: Element | null = row ?? null;
    while (el && !(el.scrollHeight > el.clientHeight + 10 && getComputedStyle(el).overflowY !== "visible")) el = el.parentElement;
    (window as unknown as { __threadScroller: Element | null }).__threadScroller = el;
    return el ? { top: Math.round(el.scrollTop), fromBottom: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) } : null;
  });

  // Tab B, same account: reply in the thread.
  const b = await context.newPage();
  await b.goto(threadUrl);
  await settle(b, () => b.getByText("reply number 39").isVisible().catch(() => false));
  await b.waitForTimeout(3000);
  const box2 = b.getByRole("textbox", { name: /thread|reply/i }).first();
  await box2.click();
  await box2.fill("a brand new reply");
  await box2.press("Enter");
  await a.bringToFront();
  await a.getByText("a brand new reply").first().waitFor({ state: "attached", timeout: 30_000 });
  await a.waitForTimeout(2000);
  const topAfter = await a.evaluate(() => {
    const el = (window as unknown as { __threadScroller: Element | null }).__threadScroller;
    return el ? { top: Math.round(el.scrollTop), fromBottom: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) } : null;
  });
  expect(topBefore!.fromBottom).toBeGreaterThan(500);
  expect(topAfter!.top, "the reader stayed where they were").toBe(topBefore!.top);
  // The reader's own reply, sent while scrolled up, still follows them down.
  const own = a.getByRole("textbox", { name: /thread|reply/i }).first();
  await own.click();
  await own.fill("my own reply from tab A");
  await own.press("Enter");
  await a.getByText("my own reply from tab A").first().waitFor({ state: "attached", timeout: 20_000 });
  await a.waitForTimeout(1500);
  const afterOwn = await a.evaluate(() => {
    const el = (window as unknown as { __threadScroller: Element | null }).__threadScroller;
    return el ? Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) : null;
  });
  expect(afterOwn, "their own reply took them to the bottom").toBeLessThan(5);
});
