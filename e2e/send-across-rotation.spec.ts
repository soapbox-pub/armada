import { expect, test } from "@playwright/test";
import { finalizeEvent, getPublicKey, nip44, type EventTemplate, type NostrEvent } from "nostr-tools";

import { makePerson, profilesOf, settle } from "./screenshotWorld";

import type { ScriptedMessage } from "./concordSeed";

// A message whose seal is still being signed when the community's keys rotate must
// go out under the new channel key, never the old one a removed member still holds.
//   ARMADA_E2E_FULL_CHROMIUM=1 npx playwright test e2e/send-across-rotation.spec.ts --workers=1

const now = Math.floor(Date.now() / 1000);

test.use({ viewport: { width: 1300, height: 850 } });

test("a send in flight across a key rotation", async ({ page, context }) => {
  test.setTimeout(300_000);
  const me = makePerson("owner", "", 286);
  const sk = me.sk;
  const published: Array<{ at: number; kind: number; pubkey: string; mark: string }> = [];
  let mark = "setup";
  await context.routeWebSocket(/.*/, (ws) => {
    ws.onMessage((msg) => {
      if (typeof msg !== "string") return;
      try {
        const [verb, arg] = JSON.parse(msg) as [string, unknown];
        if (verb === "REQ") ws.send(JSON.stringify(["EOSE", arg]));
        if (verb === "EVENT") {
          const e = arg as NostrEvent;
          published.push({ at: Date.now(), kind: e.kind, pubkey: e.pubkey, mark });
          ws.send(JSON.stringify(["OK", e.id, true, ""]));
        }
      } catch {
        // not a Nostr frame
      }
    });
  });

  // A NIP-07 signer that can hold one chat seal (kind 20013) mid-signature.
  let release: (() => void) | undefined;
  let holdNext = false;
  let held = false;
  await page.exposeFunction("__nip07", async (method: string, args: unknown[]) => {
    if (method === "getPublicKey") return getPublicKey(sk);
    if (method === "signEvent") {
      const t = args[0] as EventTemplate;
      if (t.kind === 20013 && holdNext) {
        holdNext = false;
        held = true;
        await new Promise<void>((r) => { release = r; });
      }
      return finalizeEvent(t, sk);
    }
    const key = nip44.getConversationKey(sk, args[0] as string);
    if (method === "nip44.encrypt") return nip44.encrypt(args[1] as string, key);
    if (method === "nip44.decrypt") return nip44.decrypt(args[1] as string, key);
    throw new Error(`unsupported ${method}`);
  });
  await context.addInitScript((pubkey) => {
    const call = (m: string, ...a: unknown[]) => (window as unknown as { __nip07: (m: string, a: unknown[]) => Promise<unknown> }).__nip07(m, a);
    Object.defineProperty(window, "nostr", {
      configurable: true,
      value: {
        getPublicKey: () => call("getPublicKey"),
        signEvent: (e: unknown) => call("signEvent", e),
        nip44: { encrypt: (p: string, t: string) => call("nip44.encrypt", p, t), decrypt: (p: string, c: string) => call("nip44.decrypt", p, c) },
      },
    });
    localStorage.setItem("armada:login", JSON.stringify([{ id: `extension:${pubkey}`, type: "extension", pubkey, createdAt: new Date().toISOString(), data: null }]));
    localStorage.setItem("armada:active-pubkey", pubkey);
    localStorage.setItem("armada:webpush-prompt-shown", "1");
  }, me.pubkey);

  const ana = makePerson("ana", "", 20);
  await page.goto("/e2e/screenshotSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeed));
  await page.evaluate((p) => window.__armadaSeed!(p), { self: me.pubkey, profiles: profilesOf([me, ana], now - 86400), messages: [] });
  const messages: ScriptedMessage[] = [{ channel: 0, author: ana.pubkey, agoSec: 600, content: "hello" }];
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaSeedConcordScript));
  const seeded = await page.evaluate((p) => window.__armadaSeedConcordScript!(p), {
    sk: Buffer.from(sk).toString("hex"),
    communities: [{ name: "Keys", channels: [{ name: "general" }], messages }],
  });
  const { communityId, channelIds } = seeded.communities[0];
  await page.goto(`/c/${communityId}/${channelIds[0]}`);
  await settle(page, () => page.getByText("hello", { exact: true }).isVisible().catch(() => false));
  await page.waitForTimeout(3000);
  const box = page.getByRole("textbox", { name: /Message #general/ });
  const send = async (text: string) => { await box.click(); await box.fill(text); await box.press("Enter"); };
  const wrapsSince = (m: string) => published.filter((p) => p.mark === m && p.kind === 1059);

  mark = "P";
  await send("P before the rotation");
  await page.waitForTimeout(4000);

  mark = "M-held";
  // Type first and let the typing signal (also a kind-20013 seal) go out, then hold the post's own seal.
  await box.click();
  await box.fill("M in flight across the rotation");
  await page.waitForTimeout(3000);
  holdNext = true;
  await box.press("Enter");
  await page.waitForTimeout(1500);
  expect(held, "the post's seal was held mid-signature").toBe(true);

  mark = "rotate";
  await page.getByRole("button", { name: "Community menu" }).click();
  await page.getByText("Rotate community keys").click();
  await page.getByRole("button", { name: /^Rotate keys$/ }).click();
  await page.getByText(/rotat(ed|ion complete)|keys (were )?rotated/i).first().waitFor({ timeout: 90_000 }).catch(() => {});
  await page.waitForTimeout(5000);
  expect(published.some((p) => p.mark === "rotate")).toBe(true);

  mark = "M-released";
  release?.();
  await page.waitForTimeout(5000);

  mark = "N";
  await send("N after the rotation");
  await page.waitForTimeout(5000);

  const pk = (m: string) => [...new Set(wrapsSince(m).map((w) => w.pubkey.slice(0, 12)))];
  // P is under the old key, N under the new one; M, sealed across the rotation, with N.
  expect(pk("M-released")).toHaveLength(1);
  expect(pk("M-released")).not.toEqual(pk("P"));
  expect(pk("N")).toContain(pk("M-released")[0]);
});
