import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, type NostrEvent } from "nostr-tools";

import { loginAs, makePerson, profilesOf, settle } from "./screenshotWorld";

// NIP-7D threads in a NIP-29 channel, in the shapes Flotilla and Nostrord publish: a
// kind 11 with kind-1111 comments, one nested, and Nostrord's chat announcement. Armada
// lists and opens them, answers with a comment those clients can find, and starts its own.
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/nip29-threads.spec.ts --workers=1

const now = Math.floor(Date.now() / 1000);
const HOST = "groups.test";
const URL_ = `wss://${HOST}/`;

type Filter = Record<string, unknown> & { ids?: string[]; kinds?: number[]; authors?: string[]; since?: number; until?: number; limit?: number };
const matches = (e: NostrEvent, f: Filter) =>
  (Object.entries(f).filter(([k]) => k.startsWith("#")) as Array<[string, string[]]>).every(([k, v]) => e.tags.some((t) => t[0] === k.slice(1) && v.includes(t[1]))) &&
  (!f.ids || f.ids.includes(e.id)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) &&
  (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until);

/** A relay for `events`; `accept` may refuse a publish with a reason. */
async function relay(page: Page, events: NostrEvent[], self: string, accept: (e: NostrEvent) => string | undefined) {
  await page.context().route(`https://${HOST}/**`, (r) =>
    r.fulfill({ contentType: "application/nostr+json", body: JSON.stringify({ name: "Groups", self, pubkey: self, supported_nips: [1, 11, 29], nip29: { subgroups: true } }) }),
  );
  const subs = new Map<string, { ws: WebSocketRoute; sub: string; filters: Filter[] }>();
  let n = 0;
  await page.context().routeWebSocket(/.*/, (ws) => {
    const conn = ++n;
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
            subs.set(`${conn}|${sub}`, { ws, sub, filters });
          }
          ws.send(JSON.stringify(["EOSE", sub]));
        }
        if (verb === "CLOSE") subs.delete(`${conn}|${sub}`);
        if (verb === "EVENT") {
          const e = sub as unknown as NostrEvent;
          const refusal = ours ? accept(e) : undefined;
          ws.send(JSON.stringify(["OK", e.id, !refusal, refusal ?? ""]));
          if (!ours || refusal) return;
          events.push(e);
          for (const s of subs.values()) if (s.filters.some((f) => matches(e, f))) s.ws.send(JSON.stringify(["EVENT", s.sub, e]));
        }
      } catch {
        // not a Nostr frame
      }
    });
  });
}

test.use({ viewport: { width: 1300, height: 800 } });

test("reads, answers and starts NIP-7D threads as Flotilla and Nostrord do", async ({ page }) => {
  test.setTimeout(240_000);
  const me = makePerson("derek", "", 286);
  const ana = makePerson("ana", "", 20);
  const ben = makePerson("ben", "", 200);
  const relaySk = generateSecretKey();
  const relayPk = getPublicKey(relaySk);
  const meta = (kind: number, tags: string[][]) => finalizeEvent({ kind, tags, content: "", created_at: now - 9000 }, relaySk);
  const by = (who: { sk: Uint8Array }, kind: number, ago: number, content: string, tags: string[][]) =>
    finalizeEvent({ kind, content, created_at: now - ago, tags: [["h", "lobby"], ...tags] }, who.sk);

  // Flotilla: `title`, NIP-22 comments with both halves.
  const flotilla = by(ana, 11, 5000, "Which island should we go to?", [["title", "Summer trip"]]);
  const first = by(ben, 1111, 4000, "Crete, obviously", [
    ["E", flotilla.id, URL_, ana.pubkey], ["K", "11"], ["P", ana.pubkey],
    ["e", flotilla.id, URL_, ana.pubkey], ["k", "11"], ["p", ana.pubkey],
  ]);
  // Nostrord: `title` and `subject`; a nested reply names its parent in lowercase.
  const nested = by(ana, 1111, 3900, "Too hot in August", [
    ["E", flotilla.id, URL_, ana.pubkey], ["K", "11"], ["P", ana.pubkey],
    ["e", first.id, URL_, ben.pubkey], ["k", "1111"], ["p", ben.pubkey],
  ]);
  const nostrord = by(ben, 11, 3000, "Tabs please", [["title", "Tabs or spaces"], ["subject", "Tabs or spaces"]]);
  const nevent = nip19.neventEncode({ id: nostrord.id, author: ben.pubkey, relays: [URL_], kind: 11 });
  const announcement = by(ben, 9, 2998, `Started a thread: Tabs or spaces\nnostr:${nevent}`, []);
  const events = [
    meta(39000, [["d", "lobby"], ["name", "lobby"], ["public"], ["open"]]),
    meta(39001, [["d", "lobby"], ["p", me.pubkey, "admin"]]),
    meta(39002, [["d", "lobby"], ["p", me.pubkey], ["p", ana.pubkey], ["p", ben.pubkey]]),
    by(ana, 9, 6000, "morning all", []),
    flotilla, first, nested, nostrord, announcement,
  ];
  let capTags = false;
  await relay(page, events, relayPk, (e) =>
    capTags && e.tags.filter(([name]) => name.length === 1).length > 5 ? "blocked: too many indexable tags" : undefined);

  await loginAs(page, me);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana, ben], now - 86400), messages: [] });

  await page.goto(`/s/${HOST}/lobby`);
  const title = page.getByRole("button", { name: "Summer trip" });
  await settle(page, () => title.first().isVisible().catch(() => false));

  // The timeline: titled rows, comments kept out, the announcement folded into its thread.
  await expect(page.getByRole("button", { name: "Tabs or spaces" })).toHaveCount(1);
  await expect(page.getByText("Started a thread")).toHaveCount(0);
  await expect(page.getByText("Crete, obviously")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("timeline.png") });

  // The Threads view, and a thread opened from it.
  await page.getByRole("button", { name: "Show threads" }).click();
  await expect(page.getByRole("button", { name: "New thread" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("threads.png") });
  await page.getByRole("button", { name: /Summer trip/ }).first().click();
  const panel = page.locator("aside").filter({ has: page.getByRole("button", { name: "Close thread" }) });
  await expect(panel.getByRole("heading", { name: "Summer trip" })).toBeVisible();
  await expect(panel.getByText("Too hot in August")).toBeVisible();
  // The nested reply says what it answers: the comment itself, and the line above its answer.
  await expect(panel.getByText("Crete, obviously")).toHaveCount(2);

  // Our answer is the comment both clients look for.
  const reply = async (text: string) => {
    await panel.locator("textarea").fill(text);
    await panel.locator("textarea").press("Enter");
    await expect.poll(() => events.find((e) => e.content === text)?.kind).toBe(1111);
    return events.find((e) => e.content === text)!;
  };
  const full = await reply("I vote Naxos");
  const names = (e: NostrEvent) => e.tags.map(([name]) => name).filter((name) => name.length === 1).sort().join("");
  expect(names(full)).toBe("EKPehkp");
  expect(full.tags.find(([name]) => name === "E")?.[1]).toBe(flotilla.id);
  await expect(panel.getByText("I vote Naxos")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("thread.png") });

  // An answer to a comment names the thread as its parent and points at the comment, as Flotilla does.
  await panel.getByText("Crete, obviously").first().hover({ force: true });
  await panel.getByRole("button", { name: "Reply", exact: true }).first().click();
  await panel.locator("textarea").fill("Crete is lovely");
  await panel.locator("textarea").press("Enter");
  await expect.poll(() => events.find((e) => e.content.endsWith("\n\nCrete is lovely"))?.kind).toBe(1111);
  const answer = events.find((e) => e.content.endsWith("\n\nCrete is lovely"))!;
  expect(answer.content).toMatch(/^nostr:nevent1\w+\n\n/);
  expect(answer.tags.find(([name]) => name === "e")?.[1]).toBe(flotilla.id);
  expect(answer.tags.find(([name]) => name === "q")?.[1]).toBe(first.id);
  await expect(panel.getByText("Crete is lovely")).toBeVisible();
  await expect(panel.getByText("Crete, obviously")).toHaveCount(3);
  await expect(panel.getByText("nevent1")).toHaveCount(0);

  // A relay that caps indexable tags still gets one.
  capTags = true;
  expect(names(await reply("or Paros"))).toBe("EKehk");
  capTags = false;

  // Starting one.
  await panel.getByRole("button", { name: "Close thread" }).click();
  await page.getByRole("button", { name: "New thread" }).click();
  await page.getByRole("textbox", { name: "Thread title" }).fill("Ferry times");
  const body = page.getByRole("textbox", { name: "Start the conversation" });
  await body.fill("Who has the timetable?");
  await page.screenshot({ path: test.info().outputPath("new-thread.png") });
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect.poll(() => events.find((e) => e.kind === 11 && e.pubkey === me.pubkey)?.tags.filter(([n]) => n !== "client"))
    .toEqual([["h", "lobby"], ["title", "Ferry times"]]);
  await expect(panel.getByRole("heading", { name: "Ferry times" })).toBeVisible();

  // Back in the chat it is a row like the others.
  await page.getByRole("button", { name: "Back to chat" }).click();
  await expect(page.getByRole("button", { name: "Ferry times" }).first()).toBeVisible();
});

test("shows the channel tree, General threads, join requests and who came and went", async ({ browser, page }) => {
  test.setTimeout(240_000);
  const me = makePerson("derek", "", 286);
  const ana = makePerson("ana", "", 20);
  const ben = makePerson("ben", "", 200);
  const carol = makePerson("carol", "", 120);
  const relaySk = generateSecretKey();
  const relayPk = getPublicKey(relaySk);
  const group = (id: string, ...tags: string[][]) => [
    finalizeEvent({ kind: 39000, content: "", created_at: now - 9000, tags: [["d", id], ["name", id], ["public"], ["open"], ...tags] }, relaySk),
    finalizeEvent({ kind: 39001, content: "", created_at: now - 9000, tags: [["d", id], ["p", me.pubkey, "admin"]] }, relaySk),
    finalizeEvent({ kind: 39002, content: "", created_at: now - 9000, tags: [["d", id], ["p", me.pubkey], ["p", ana.pubkey]] }, relaySk),
  ];
  const by = (sk: Uint8Array, kind: number, ago: number, content: string, tags: string[][]) =>
    finalizeEvent({ kind, content, created_at: now - ago, tags }, sk);
  const general = by(ana.sk, 11, 5000, "Volleyball or frisbee?", [["title", "Beach games"]]);
  const comment = by(ben.sk, 1111, 4000, "Frisbee", [
    ["E", general.id, URL_, ana.pubkey], ["K", "11"], ["P", ana.pubkey],
    ["e", general.id, URL_, ana.pubkey], ["k", "11"], ["p", ana.pubkey],
  ]);
  const request = by(carol.sk, 9021, 300, "Ana sent me", [["h", "lobby"]]);
  const events = [
    ...group("hq", ["child", "lobby"]),
    ...group("lobby", ["parent", "hq"]),
    ...group("news", ["supported_kinds", "11", "1111", "7"]),
    general, comment, request,
    by(ana.sk, 9, 6000, "morning all", [["h", "lobby"]]),
    by(relaySk, 9000, 5900, "", [["h", "lobby"], ["p", ben.pubkey]]),
    by(me.sk, 9001, 5800, "", [["h", "lobby"], ["p", ben.pubkey]]),
  ];
  const seed = async (on: Page) => {
    await relay(on, events, relayPk, () => undefined);
    await loginAs(on, me);
    await on.goto("/e2e/screenshotSeed.html");
    await on.waitForFunction(() => Boolean(window.__armadaSeed));
    await on.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana, ben, carol], now - 86400), messages: [] });
  };
  const published = (kind: number) => events.filter((e) => e.kind === kind && e.pubkey === me.pubkey);
  const bare = (e: NostrEvent | undefined) => e?.tags.filter(([name]) => name !== "client");
  await seed(page);

  await page.goto(`/s/${HOST}/lobby`);
  const waiting = page.getByText("1 person wants to join");
  await settle(page, () => waiting.isVisible().catch(() => false));

  // The child sits under its parent, further in.
  const link = (id: string) => page.locator(`a[href$="/${id}"]`).first();
  const [hq, lobby] = [(await link("hq").boundingBox())!, (await link("lobby").boundingBox())!];
  expect(lobby.x).toBeGreaterThan(hq.x);
  expect(lobby.y).toBeGreaterThan(hq.y);

  await expect(page.getByText("ben joined")).toBeVisible();
  await expect(page.getByText("ben was removed")).toBeVisible();

  // Letting someone in.
  await waiting.click();
  await expect(page.getByText("Ana sent me")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("requests.png") });
  await page.getByRole("button", { name: "Let in" }).click();
  await expect.poll(() => bare(published(9000)[0])).toEqual([["h", "lobby"], ["p", carol.pubkey]]);
  await expect(waiting).toHaveCount(0);
  await expect(page.getByText("carol joined")).toBeVisible();

  // A subchannel says where it goes.
  await page.locator("main header").first().getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Create subchannel" }).click();
  await expect(page.getByRole("dialog")).toContainText("#lobby");
  await page.keyboard.press("Escape");

  // A channel for threads alone is its threads.
  await page.goto(`/s/${HOST}/news`);
  await expect(page.getByRole("button", { name: "New thread" })).toBeVisible();
  await expect(page.getByPlaceholder(/^Message/)).toHaveCount(0);

  // Flotilla's General: a thread in no channel, answered and started without an `h`.
  await page.goto(`/s/${HOST}/threads`);
  await page.getByRole("button", { name: /Beach games/ }).first().click();
  const panel = page.locator("aside").filter({ has: page.getByRole("button", { name: "Close thread" }) });
  const row = panel.locator('[data-scroll-anchor^="reply:"]').filter({ hasText: "Frisbee" });
  await row.hover();
  await row.getByRole("button", { name: "Reply", exact: true }).click();
  await panel.locator("textarea").fill("I have one");
  await panel.locator("textarea").press("Enter");
  await expect.poll(() => bare(published(1111)[0])).toEqual([
    ["E", general.id, `wss://${HOST}`, ana.pubkey], ["K", "11"], ["P", ana.pubkey],
    ["e", general.id, `wss://${HOST}`, ana.pubkey], ["k", "11"], ["p", ana.pubkey],
    ["q", comment.id, `wss://${HOST}`, ben.pubkey], ["p", ben.pubkey],
  ]);
  await row.first().hover();
  await row.first().getByRole("button", { name: /👍/ }).first().click();
  await expect.poll(() => published(7)[0]?.tags.find(([name]) => name === "e")?.[1]).toBe(comment.id);
  expect(published(7)[0].tags.some(([name]) => name === "h")).toBe(false);
  await page.screenshot({ path: test.info().outputPath("general.png") });

  await page.getByRole("button", { name: "New thread" }).click();
  await page.getByRole("textbox", { name: "Thread title" }).fill("Who drives?");
  await page.getByRole("textbox", { name: "Start the conversation" }).fill("Two cars");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect.poll(() => bare(published(11)[0])).toEqual([["title", "Who drives?"]]);

  // On a phone the thread takes the page.
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL })).newPage();
  await seed(phone);
  await phone.goto(`/s/${HOST}/threads`);
  const item = phone.getByRole("button", { name: /Beach games/ }).first();
  await settle(phone, () => item.isVisible().catch(() => false));
  await phone.screenshot({ path: test.info().outputPath("phone-list.png") });
  await item.tap();
  await expect(phone.getByRole("heading", { name: "Beach games" })).toBeVisible();
  await expect(item).toBeHidden();
  await phone.screenshot({ path: test.info().outputPath("phone-thread.png") });
  await phone.context().close();
});
