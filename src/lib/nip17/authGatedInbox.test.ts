// NIP-17 delivery to a recipient whose inbox sits behind NIP-42, as relay.tools' interceptor
// proxy runs it (auth.nostr1.com and friends), and whose kind 10050 lives only on their own
// outbox relays. Real sockets: the AUTH ordering is the point.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { NPool, NRelay1, type NostrEvent, type NostrFilter } from "@nostrify/nostrify";
import { finalizeEvent, generateSecretKey, getPublicKey, matchFilters, verifyEvent } from "nostr-tools";
import { decrypt, encrypt, getConversationKey } from "nostr-tools/nip44";

import { confirmedWithoutInbox, discoverDmRelaysFor, readPeerInboxAnonymously } from "@/hooks/useDmRelayList";
import { anonymousRelays } from "@/lib/anonymousRelays";
import { publishAfterAuth } from "@/lib/relayAuthSettled";
import { deliverWrap, retryAfterAuth } from "./inboxDelivery";
import { buildDmRumor, dmChatTags, sealDmRumor, wrapDmSeal, type Dm17Signer } from "./protocol";

interface TestRelay { url: string; events: NostrEvent[]; authed: string[]; wss: WebSocketServer }

/**
 * `gated`: the interceptor's contract — a challenge on connect, and before AUTH every EVENT
 * is dropped with `OK false auth-required` and every REQ CLOSED the same way.
 */
function startRelay(gated: boolean): Promise<TestRelay> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    const relay: TestRelay = { url: "", events: [], authed: [], wss };
    wss.on("listening", () => {
      relay.url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}`;
      resolve(relay);
    });
    wss.on("connection", (ws: WebSocket) => {
      const send = (msg: unknown[]) => ws.send(JSON.stringify(msg));
      const challenge = crypto.randomUUID();
      let authed = !gated;
      if (gated) send(["AUTH", challenge]);
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg[0] === "AUTH") {
          const ev = msg[1] as NostrEvent;
          const tag = (name: string) => ev.tags.find(([k]) => k === name)?.[1];
          authed = ev.kind === 22242 && verifyEvent(ev) && tag("challenge") === challenge && tag("relay") === relay.url;
          if (authed) relay.authed.push(ev.pubkey);
          send(["OK", ev.id, authed, authed ? "" : "restricted: invalid auth"]);
        } else if (msg[0] === "EVENT") {
          const ev = msg[1] as NostrEvent;
          if (!authed) {
            send(["AUTH", challenge]);
            send(["OK", ev.id, false, "auth-required: you must auth"]);
            return;
          }
          const dup = relay.events.some((e) => e.id === ev.id);
          if (!dup) relay.events.push(ev);
          send(["OK", ev.id, true, dup ? "duplicate: have this event" : ""]);
        } else if (msg[0] === "REQ") {
          const [, id, ...filters] = msg as [string, string, ...NostrFilter[]];
          if (!authed) {
            send(["AUTH", challenge]);
            send(["CLOSED", id, "auth-required: you must auth"]);
            return;
          }
          for (const e of relay.events.filter((e) => matchFilters(filters, e))) send(["EVENT", id, e]);
          send(["EOSE", id]);
        }
      });
    });
  });
}

function account(signDelayMs = 0) {
  const sk = generateSecretKey();
  const signer: Dm17Signer = {
    signEvent: async (template) => {
      if (signDelayMs) await new Promise((r) => setTimeout(r, signDelayMs));
      return finalizeEvent(template, sk);
    },
    nip44: {
      encrypt: async (pk, text) => encrypt(text, getConversationKey(sk, pk)),
      decrypt: async (pk, text) => decrypt(text, getConversationKey(sk, pk)),
    },
  };
  return { sk, pk: getPublicKey(sk), signer };
}

/** NostrProvider's arrangement: every connection answers AUTH with the account key. */
function poolFor(signer: Dm17Signer) {
  return new NPool<NRelay1>({
    open: (url) => new NRelay1(url, {
      backoff: false,
      auth: (challenge) => signer.signEvent({
        kind: 22242, content: "", tags: [["relay", url], ["challenge", challenge]], created_at: Math.floor(Date.now() / 1000),
      }),
    }),
    reqRouter: async () => new Map(),
    eventRouter: async () => [],
  });
}

let indexer: TestRelay;
let outbox: TestRelay;
let inbox: TestRelay;
let gatedOutbox: TestRelay;
const recipient = account();

beforeAll(async () => {
  [indexer, outbox, inbox, gatedOutbox] = await Promise.all([startRelay(false), startRelay(false), startRelay(true), startRelay(true)]);
  const relayList = finalizeEvent({ kind: 10002, content: "", created_at: 2_000, tags: [["r", outbox.url]] }, recipient.sk);
  const dmInbox = finalizeEvent({ kind: 10050, content: "", created_at: 1_000, tags: [["relay", inbox.url]] }, recipient.sk);
  // The indexer the sender reads has their 10002; the 10050 is only on their outbox relay.
  indexer.events.push(relayList);
  outbox.events.push(relayList, dmInbox);
});

afterAll(() => {
  for (const relay of [indexer, outbox, inbox, gatedOutbox]) relay.wss.close();
});

describe("NIP-17 to an inbox found only on a stranger's own relays", () => {
  it("doesn't call the inbox missing, and a send finds it without authenticating", async () => {
    const sender = account();
    const pool = poolFor(sender.signer);
    try {
      const found = await discoverDmRelaysFor(pool, recipient.pk, [indexer.url], AbortSignal.timeout(5000), { followPeerRelays: false });
      expect(found.relays).toEqual([]);
      expect(confirmedWithoutInbox(found)).toBe(false);

      const anonymous = anonymousRelays();
      try {
        const read = await readPeerInboxAnonymously(anonymous, recipient.pk, found, AbortSignal.timeout(5000));
        expect(read).toEqual({ relays: [inbox.url], confirmed: true });
      } finally {
        await anonymous.close();
      }
      expect(outbox.authed).toEqual([]);
    } finally {
      await pool.close();
    }
  });

  it("asks an outbox relay that wants AUTH nothing as the sender, and doesn't conclude 'no inbox'", async () => {
    const anonymous = anonymousRelays();
    try {
      const read = await readPeerInboxAnonymously(
        anonymous,
        recipient.pk,
        { relays: [], confirmed: true, unasked: [gatedOutbox.url] },
        AbortSignal.timeout(5000),
      );
      expect(confirmedWithoutInbox(read)).toBe(false);
    } finally {
      await anonymous.close();
    }
    expect(gatedOutbox.authed).toEqual([]);
  });
});

describe("NIP-17 to an AUTH-gated inbox with a slow signer", () => {
  it("counts the wrap delivered once the AUTH the signer was slow to sign goes through", async () => {
    // The signer takes longer to sign the AUTH than the send waits (an Amber or bunker prompt).
    const sender = account(600);
    const pool = poolFor(sender.signer);
    try {
      const rumor = buildDmRumor({ kind: 14, content: "hi", tags: dmChatTags([recipient.pk]), pubkey: sender.pk });
      const seal = await sealDmRumor(rumor, recipient.pk, sender.signer);
      const wrap = await wrapDmSeal(seal, recipient.pk);

      const first = deliverWrap((url, w, signal) => pool.relay(url).event(w, { signal }), wrap, recipient.pk, [inbox.url], [], AbortSignal.timeout(150));
      const miss = await first.inbox;
      expect(miss).toEqual({ pubkey: recipient.pk, cause: "refused", refusals: [{ url: inbox.url }] });

      const after = await retryAfterAuth(miss!, wrap, (url, w, signal) => publishAfterAuth(pool.relay(url), w, signal, 150), 5000);
      expect(after).toBeUndefined();
      expect(inbox.events.map((e) => e.id)).toContain(wrap.id);
      expect(inbox.authed).toContain(sender.pk);
    } finally {
      await pool.close();
    }
  });
});
