#!/usr/bin/env node
/**
 * Probe relays' NIP-77 support the way the access-plane sync uses it (`syncPlaneFrom`):
 *
 *   node scripts/nip77-probe.mjs                 # the CORD-05 stock relays
 *   node scripts/nip77-probe.mjs wss://relay.example
 *   SCALE=1 [AUTHOR=<hex>] node scripts/nip77-probe.mjs   # whole-set checks, below
 *
 * For each relay: reconcile a small public set (two well-known keys' kind 0/3/10002) from an
 * empty copy and fetch the ids it names by id, as a sync does; then reconcile an access-plane
 * filter (kind 1059 by a throwaway key) before and after NIP-42 AUTH as that key, which is
 * how a plane is read on a relay that gates wraps. Read-only: nothing is published.
 */
import { finalizeEvent, generateSecretKey, getPublicKey, nip77 } from "nostr-tools";

import { STOCK_RELAYS } from "../src/concord/lib/stockRelays.ts";

const relays = process.argv.slice(2).length > 0 ? process.argv.slice(2) : STOCK_RELAYS;
/** fiatjaf and jack: public keys whose profile and lists most relays hold. */
const KNOWN = ["3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d", "82341f882b6eabcd2ba7f1ef90aad961cf074af15b9ef44a09f9d2a8fbfbe6a2"];
const TIMEOUT_MS = 15_000;

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const listeners = new Set();
    let challenge;
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg[0] === "AUTH") challenge = msg[1];
      for (const l of [...listeners]) l(msg);
    };
    ws.onopen = () =>
      resolve({
        send: (msg) => ws.send(JSON.stringify(msg)),
        on: (l) => (listeners.add(l), () => listeners.delete(l)),
        challenge: () => challenge,
        close: () => ws.close(),
      });
    ws.onerror = () => reject(new Error("connection failed"));
    setTimeout(() => reject(new Error("connection timed out")), TIMEOUT_MS);
  });
}

/** Wait for the first message `match` accepts. */
function next(conn, match, ms = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const off = conn.on((msg) => {
      const hit = match(msg);
      if (hit === undefined) return;
      off();
      clearTimeout(timer);
      resolve(hit);
    });
    const timer = setTimeout(() => {
      off();
      reject(new Error("no answer"));
    }, ms);
  });
}

/** One NIP-77 reconciliation from `ids` (none: an empty copy); the relay's NEG-ERR or CLOSED throws. */
async function reconcile(conn, filter, ids = []) {
  const storage = new nip77.NegentropyStorageVector();
  for (const { id, at } of ids) storage.insert(at, id);
  storage.seal();
  const neg = new nip77.Negentropy(storage, 40_000);
  const sub = `probe-${Math.random().toString(36).slice(2)}`;
  const need = [];
  const have = [];
  let rounds = 0;
  let msg = neg.initiate();
  conn.send(["NEG-OPEN", sub, filter, msg]);
  for (;;) {
    const reply = await next(conn, (m) => (m[1] === sub && (m[0] === "NEG-MSG" || m[0] === "NEG-ERR" || m[0] === "CLOSED") ? m : undefined));
    if (reply[0] !== "NEG-MSG") throw new Error(`${reply[0]} ${reply[2] ?? ""}`.trim());
    rounds++;
    msg = neg.reconcile(reply[2], (id) => have.push(id), (id) => need.push(id));
    if (!msg) break;
    conn.send(["NEG-MSG", sub, msg]);
  }
  conn.send(["NEG-CLOSE", sub]);
  return { need, have, rounds };
}

/** Fetch `ids` by id, as a sync's batches do. */
async function fetchIds(conn, ids) {
  const sub = `ids-${Math.random().toString(36).slice(2)}`;
  const got = [];
  const done = next(conn, (m) => (m[1] === sub && (m[0] === "EOSE" || m[0] === "CLOSED") ? m : undefined));
  const off = conn.on((m) => {
    if (m[0] === "EVENT" && m[1] === sub) got.push(m[2]);
  });
  // With its limit: relays answer a REQ without one with 100 at most, whatever it names.
  conn.send(["REQ", sub, { ids, limit: ids.length }]);
  const end = await done;
  off();
  conn.send(["CLOSE", sub]);
  if (end[0] === "CLOSED") throw new Error(`CLOSED ${end[2]}`);
  return got;
}

async function auth(conn, sk) {
  const challenge = conn.challenge() ?? (await next(conn, (m) => (m[0] === "AUTH" ? m[1] : undefined), 3_000).catch(() => undefined));
  if (!challenge) return "no challenge";
  const event = finalizeEvent({ kind: 22242, created_at: Math.floor(Date.now() / 1000), tags: [["relay", conn.url], ["challenge", challenge]], content: "" }, sk);
  conn.send(["AUTH", event]);
  const ok = await next(conn, (m) => (m[0] === "OK" && m[1] === event.id ? m : undefined));
  return ok[2] ? "accepted" : `refused: ${ok[3]}`;
}

/** NIP-45: the relay's count for `filter`, or why there is none. */
async function count(conn, filter) {
  const sub = `count-${Math.random().toString(36).slice(2)}`;
  const answer = next(conn, (m) => (m[1] === sub && (m[0] === "COUNT" || m[0] === "CLOSED") ? m : undefined));
  conn.send(["COUNT", sub, filter]);
  const m = await answer;
  if (m[0] === "CLOSED") throw new Error(`CLOSED ${m[2]}`);
  return `${m[2].count}${m[2].approximate ? "~" : ""}`;
}

/** The newest `limit` of `filter`, as a device's copy: id and time. */
async function newest(conn, filter, limit) {
  const sub = `page-${Math.random().toString(36).slice(2)}`;
  const got = [];
  const done = next(conn, (m) => (m[1] === sub && (m[0] === "EOSE" || m[0] === "CLOSED") ? m : undefined));
  const off = conn.on((m) => {
    if (m[0] === "EVENT" && m[1] === sub) got.push(m[2]);
  });
  conn.send(["REQ", sub, { ...filter, limit }]);
  await done;
  off();
  conn.send(["CLOSE", sub]);
  return got.map((e) => ({ id: e.id, at: e.created_at }));
}

/**
 * Whether a reconciliation covers the whole set, the way a duty needs it to: from an empty copy
 * against NIP-45's count; from the newest 100 (which it must not call missing, and must name
 * last, since a sync fetches `need` reversed as newest first); and one 200-id fetch whole.
 */
async function scale(conn, filter) {
  const total = await count(conn, filter).catch((e) => e.message);
  const t = Date.now();
  const empty = await reconcile(conn, filter);
  const ms = Date.now() - t;
  const held = await newest(conn, filter, 100);
  const partial = await reconcile(conn, filter, held);
  const at = new Map(empty.need.map((id, i) => [id, i]));
  const tail = held.map((h) => at.get(h.id)).filter((i) => i !== undefined);
  const lastFirst = tail.length > 0 ? Math.min(...tail) >= empty.need.length - held.length - 20 : "n/a";
  const batch = empty.need.slice(-300, -100);
  const f0 = Date.now();
  const fetched = batch.length > 0 ? await fetchIds(conn, batch) : [];
  const bytes = fetched.reduce((n, e) => n + JSON.stringify(e).length, 0);
  return [
    `count ${total}`,
    `from empty: ${empty.need.length} named, ${empty.rounds} round(s), ${ms} ms`,
    `from newest ${held.length}: ${partial.need.length} named, ${partial.have.length} called missing`,
    `newest named last: ${lastFirst}`,
    `by id: ${fetched.length}/${batch.length} in ${Date.now() - f0} ms (${Math.round(bytes / 1024)} KB)`,
  ].join("; ");
}

const SCALE = process.env.SCALE === "1";
const hoursAgo = (h) => Math.floor(Date.now() / 1000) - h * 3600;
/** Gift-wrap relays answer a 1059 reconciliation only by author: AUTHOR names a busy plane's. */
const SCALE_FILTERS = process.env.AUTHOR
  ? [[`1059 by ${process.env.AUTHOR.slice(0, 8)}`, { kinds: [1059], authors: [process.env.AUTHOR] }]]
  : [["1059 6h", { kinds: [1059], since: hoursAgo(6) }], ["kind 1 6h", { kinds: [1], since: hoursAgo(6) }]];

for (const url of relays) {
  const line = [url.padEnd(32)];
  let conn;
  try {
    conn = await connect(url);
    conn.url = url;
    if (SCALE) {
      for (const [label, filter] of SCALE_FILTERS) {
        console.log(`${url} ${label}: ${await scale(conn, filter).catch((e) => `failed: ${e.message}`)}`);
      }
      continue;
    }
    // A public set, from an empty copy, then fetched by id.
    const started = Date.now();
    const pub = await reconcile(conn, { kinds: [0, 3, 10002], authors: KNOWN });
    const fetched = pub.need.length > 0 ? await fetchIds(conn, pub.need) : [];
    line.push(`public: ${pub.need.length} named in ${pub.rounds} round(s), ${fetched.length} fetched by id (${Date.now() - started} ms)`);
    // An access-plane filter, before and after AUTH as its author.
    const sk = generateSecretKey();
    const plane = { kinds: [1059], authors: [getPublicKey(sk)] };
    const before = await reconcile(conn, plane).then((r) => `ok (${r.need.length})`, (e) => e.message);
    const authed = await auth(conn, sk).catch((e) => e.message);
    const after = await reconcile(conn, plane).then((r) => `ok (${r.need.length})`, (e) => e.message);
    line.push(`plane: ${before}; AUTH ${authed}; then ${after}`);
  } catch (e) {
    line.push(`failed: ${e.message}`);
  } finally {
    conn?.close();
  }
  console.log(line.join(" | "));
}
process.exit(0);
