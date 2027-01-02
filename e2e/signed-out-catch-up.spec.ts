import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { matchFilters, nip19, type Filter, type NostrEvent } from "nostr-tools";
import { createRumor, createSeal, createWrap } from "nostr-tools/nip59";

import { makePerson, type Person } from "./screenshotWorld";

// Messages sent to an account while it is signed out, with another account in use on the
// same relay meanwhile, are all there once it signs back in, in rooms nobody opens too.
//
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/signed-out-catch-up.spec.ts

/** The relay `__armadaSeedConcordMany` puts its communities on. */
const RELAY = "wss://relay.invalid/";
/** How long after `me`'s messages the other account's arrives: past the wire cursor's 60 s overlap. */
const OTHER_AFTER_MS = 110_000;
/** Per community: together more than the wire replays below its cursor (`CONCORD_LATE_REPLAY_LIMIT`). */
const MISSED = 20;

/** One relay, shared by both accounts: stores, replays by filter (newest first, `limit` kept), pushes live. */
function fakeRelay(page: Page) {
  const events: NostrEvent[] = [];
  const subs = new Map<WebSocketRoute, Map<string, Filter[]>>();
  const route = page.context().routeWebSocket((url) => !url.hostname.includes("localhost"), (ws) => {
    subs.set(ws, new Map());
    const ours = ws.url().includes("relay.invalid");
    ws.onMessage((msg) => {
      if (typeof msg !== "string") return;
      try {
        const [verb, ...args] = JSON.parse(msg) as [string, ...unknown[]];
        if (verb === "REQ") {
          const [id, ...filters] = args as [string, ...Filter[]];
          const out = new Map<string, NostrEvent>();
          if (ours) {
            subs.get(ws)!.set(id, filters);
            for (const f of filters) {
              const found = events.filter((ev) => matchFilters([f], ev)).sort((a, b) => b.created_at - a.created_at);
              for (const ev of found.slice(0, f.limit ?? 500)) out.set(ev.id, ev);
            }
          }
          for (const ev of out.values()) ws.send(JSON.stringify(["EVENT", id, ev]));
          ws.send(JSON.stringify(["EOSE", id]));
        } else if (verb === "CLOSE") {
          subs.get(ws)?.delete(args[0] as string);
        } else if (verb === "EVENT") {
          ws.send(JSON.stringify(["OK", (args[0] as NostrEvent).id, true, ""]));
        }
      } catch {
        // not a Nostr frame
      }
    });
    ws.onClose(() => subs.delete(ws));
  });
  return {
    route,
    publish(...published: NostrEvent[]) {
      for (const ev of published) {
        events.push(ev);
        for (const [ws, byId] of subs) {
          for (const [id, filters] of byId) if (matchFilters(filters, ev)) ws.send(JSON.stringify(["EVENT", id, ev]));
        }
      }
    },
  };
}

const loginOf = (who: Person) => ({
  id: `nsec:${who.pubkey}`,
  type: "nsec" as const,
  pubkey: who.pubkey,
  createdAt: new Date().toISOString(),
  data: { nsec: nip19.nsecEncode(who.sk) },
});

function dmWrap(from: Person, to: Person, content: string): NostrEvent {
  const rumor = createRumor({ kind: 14, content, tags: [["p", to.pubkey]] }, from.sk);
  return createWrap(createSeal(rumor, from.sk, to.pubkey), to.pubkey);
}

const hex = (sk: Uint8Array) => Buffer.from(sk).toString("hex");
const cursorOf = (page: Page) => page.evaluate(async ([relay]) => {
  const { getArmadaDB } = await import(/* @vite-ignore */ "/src/lib/db/armadaDB.ts" as string);
  return (await getArmadaDB().kv.list({ prefix: "wire-cursor:" })).filter((e: { key: string }) => e.key.includes(relay.replace(/\/$/, "")));
}, [RELAY] as const);

async function signedOutThenBack(page: Page, otherIsActive: boolean) {
  const me = makePerson("viewer", "", 286);
  const other = makePerson("other", "", 120);
  const peer = makePerson("peer", "", 20);
  const relay = fakeRelay(page);
  await relay.route;

  // Seeded with nobody logged in, then both accounts on the device and `me` active.
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordMany));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordMany!(p), {
    sk: hex(me.sk), communities: 2, members: 3, messages: 20, later: MISSED, laterInMs: 45_000,
    lines: ["the tide is out", "anyone at the pier", "boat leaves at six", "bring a coat"],
  });
  // The other account is in a community of its own on that relay; its message comes later still.
  const others = await page.evaluate((p) => window.__armadaSeedConcordMany!(p), {
    sk: hex(other.sk), communities: 1, members: 3, messages: 20, later: 1, laterInMs: 45_000 + OTHER_AFTER_MS, lines: ["low water at noon"],
  });
  relay.publish(...seeded.wraps, ...others.wraps);
  await page.evaluate(([logins, active, pks, url]) => {
    localStorage.setItem("armada:login", logins as string);
    localStorage.setItem("armada:active-pubkey", active as string);
    localStorage.setItem("armada:webpush-prompt-shown", "1");
    for (const pk of pks as string[]) {
      localStorage.setItem(`armada:relay-prompt-shown:${pk}`, "1");
      localStorage.setItem(`armada:app-config:${pk}`, JSON.stringify({ dmRelays: [url], useAppRelays: false, automaticSettingsSync: false }));
    }
  }, [JSON.stringify([loginOf(me), loginOf(other)]), me.pubkey, [me.pubkey, other.pubkey], RELAY] as const);

  // `me` in use: the wire reads the relay and keeps its cursor.
  await page.goto("/dm");
  await expect.poll(async () => (await cursorOf(page)).length, { timeout: 60_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(8_000);

  // What the account menu's "Log out" and "Add account" call, each of which reloads.
  const reloaded = page.waitForEvent("load");
  await page.evaluate(async ([logins, id]) => {
    const { signOutAccount } = await import(/* @vite-ignore */ "/src/lib/switchAccount.ts" as string);
    await signOutAccount(JSON.parse(logins), id);
  }, [JSON.stringify([loginOf(me), loginOf(other)]), loginOf(me).id] as const).catch(() => undefined);
  await reloaded;
  await page.waitForTimeout(3_000);

  // Sent while `me` is signed out.
  await page.waitForTimeout(Math.max(0, seeded.laterAtMs - Date.now()));
  relay.publish(...seeded.laterWraps, dmWrap(peer, me, "sent while signed out"));
  // Past the cursor's overlap, something arrives for the account in use.
  await page.waitForTimeout(Math.max(0, others.laterAtMs - Date.now()));
  if (otherIsActive) relay.publish(...others.laterWraps);
  await page.waitForTimeout(8_000);

  const back = page.waitForEvent("load");
  await page.evaluate(async ([logins, login]) => {
    const { addAndSwitchAccount } = await import(/* @vite-ignore */ "/src/lib/switchAccount.ts" as string);
    await addAndSwitchAccount(JSON.parse(logins), JSON.parse(login));
  }, [JSON.stringify([loginOf(other)]), JSON.stringify(loginOf(me))] as const).catch(() => undefined);
  await back;

  /** How many of the messages sent meanwhile each community holds, and whether the DM is here. */
  return () => page.evaluate(async ([self, communities]) => {
    const { getArmadaDB } = await import(/* @vite-ignore */ "/src/lib/db/armadaDB.ts" as string);
    const { dm17Store } = await import(/* @vite-ignore */ "/src/lib/nip17/dm17Store.ts" as string);
    type Row = { content: string };
    const held = await Promise.all((communities as string[]).map(async (id) =>
      ((await getArmadaDB().tenant(`c2:${id}`).query([{ kinds: [9] }])) as Row[]).filter((r) => r.content.includes("-later-")).length));
    const dms = ((await dm17Store(self).query([{ kinds: [14] }])) as Row[]).filter((r) => r.content === "sent while signed out").length;
    return { held, dms };
  }, [me.pubkey, seeded.communities.map((c) => c.communityId)] as const);
}

test.use({ viewport: { width: 1200, height: 800 } });

for (const otherIsActive of [false, true]) {
  test(`messages sent while signed out arrive on signing back in, the other account ${otherIsActive ? "receiving its own" : "idle"}`, async ({ page }) => {
    test.setTimeout(300_000);
    const held = await signedOutThenBack(page, otherIsActive);
    await expect.poll(held, { timeout: 60_000 }).toEqual({ held: [MISSED, MISSED], dms: 1 });
  });
}
