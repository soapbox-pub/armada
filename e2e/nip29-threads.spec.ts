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
    r.fulfill({ contentType: "application/nostr+json", body: JSON.stringify({ name: "Groups", self, pubkey: self, supported_nips: [1, 11, 29] }) }),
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

  // A relay that caps indexable tags still gets one.
  capTags = true;
  expect(names(await reply("or Paros"))).toBe("EKPh");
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
