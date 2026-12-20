#!/usr/bin/env node
/**
 * Autonomous performance run: boots a PRODUCTION build of the real app in
 * headless Chromium, logged in as a throwaway key with a seeded DM history,
 * drives it through the situations users complain about, and writes what
 * `src/lib/perfRuntime.ts` and the browser measured.
 *
 *   npm run perf:profile                 # build + run every scenario
 *   node scripts/perf-profile.mjs --skip-build --idle 60
 *   node scripts/perf-profile.mjs --only idle-thread,switch
 *   node scripts/perf-profile.mjs --only concord-switch --cpu-profile   # + hot functions
 *   node scripts/perf-profile.mjs --react-timings   # per-component self ms (inflates CPU)
 *   node scripts/perf-profile.mjs --cpu-throttle 4   # the main thread N× slower, nearer a phone
 *   node scripts/perf-profile.mjs --only concord-idle --listener-sites   # where idle listeners pile up
 *
 * Scenarios (each a fresh page on the same seeded origin):
 *   dm-walk      a fresh account whose 3000 DMs are on its DM relay and none
 *                on disk: the DM list open, untouched, while the inbox scan and
 *                the background history walk read them (--walk-sec <s>, 90)
 *   landing      logged-out root, idle
 *   boot         cold load straight into the big DM thread
 *   idle-thread  the big thread open, nobody touching anything
 *   scroll       paging the big thread's history back to the top
 *   switch       hopping between conversations, with heap after forced GC
 *                between rounds (a leak is a rising floor, not a rising peak)
 *   concord-boot    cold load into a seeded community's 3000-message #general
 *   concord-idle    #general open, nobody touching anything
 *   concord-scroll  paging #general's history back
 *   concord-switch  hopping between the community's channels, heap per round
 *                   (--switch-rounds <n>, 4; --heap-snapshot diffs round 1 against the last)
 *   leak         the same tour of the app (DM threads, the DM list, channels,
 *                notifications, settings, a profile) round after round, with the
 *                heap/DOM/listener floor after a forced GC per round, a census of
 *                the query cache and module caches, and a heap-snapshot diff of
 *                round 2 against the last (`leak-diff.txt`: what grew, and what
 *                holds it). --leak-rounds <n> (10)
 *                   (--ranked seeds the community on the vsk-13 Roster, so the
 *                   owner's background Concord duties stay mounted)
 *   actions      what each common action costs on its own, repeated (--action-reps, 8):
 *                main-thread ms per action until the page goes quiet (script, layout,
 *                style), and what it leaves behind once collected (heap KB, DOM
 *                nodes and listeners per action: the slope of the post-GC floors);
 *                --alloc-profile samples where each action allocates (what its GC costs);
 *                --action-renders lists the components each action renders (with
 *                --react-timings, their self ms);
 *                --action-heap <a,b> diffs a heap snapshot from the second repetition
 *                against the last, for each action whose name contains one of them
 *   row-anatomy  what one message row costs while mounted: a channel not yet opened
 *                against a page with no timeline (DOM nodes, listeners, heap per row;
 *                with --listener-sites, which code added the listeners)
 *   concord-type    composing in #general: per-keystroke cost to the next frame
 *   concord-type-touch  the same, phone-sized with touch emulation
 *   concord-walk    a community with only each channel's newest page on disk and
 *                   its whole history (7200 wraps) on the relay: #general open,
 *                   untouched, while the background history walk reads the rest
 *                   (--walk-sec <s>, 90). Reports how far it got and what it cost
 *   concord-many    many joined communities (--communities <n>, 20), each owned by
 *                   another key with a Guestbook of --members <n> (400) Joins, their
 *                   Control and Guestbook wraps on the relay: a cold boot and a warm
 *                   reload into one #general, measuring its paint and when the wire
 *                   first subscribes each community's chat (--window-sec <s>, 45).
 *                   --missed <n> (30) newer #general messages per community wait only
 *                   on the relay, sent during a two-hour absence the wire's cursor
 *                   predates: how soon the open channel shows them, and how many each
 *                   community has stored by the window's end. --later <n> (10) more
 *                   reach the relay between the cold boot and the warm reload, which
 *                   is measured the same way
 *   concord-live    messages arriving live in an open #general (--live-messages <n>, 30
 *                   each): main-thread cost per arrival with the default window, then
 *                   again after paging back has grown it to the whole history
 *   dm-many      the seeded account (40 conversations) back after 30 minutes away,
 *                20 DMs waiting on its two DM relays, one answering 3s late (and also
 *                one of its own relays, where it keeps no contact list): a cold boot into the DM list, then a
 *                warm reload into the thread 10 more arrived in while it was closed;
 *                when the list/thread paints and the newest DM shows (--window-sec, 30)
 *   routes       a boot into each page with no message timeline (notifications,
 *                settings, discover, invites, a profile): when the wire starts
 *   discover     /discover idle — the one scenario with real relay traffic
 *   discover-all /discover with "show all communities" on, scrolled 30 times
 *                so every page of listings loads and its cards mount
 *   live-switch  switching in and out of a REAL community, joined from an
 *                invite given as `--invite <url>` (or ARMADA_PERF_INVITE);
 *                skipped without one. Reads its real relays; every publish is
 *                still swallowed here. The invite carries the community's
 *                keys in its fragment, so it is never written to a report.
 *
 *   node scripts/perf-profile.mjs --skip-build --cpu-profile --only live-switch --invite 'https://armada.buzz/invite/naddr1…#…'
 *     --settle <sec>  how long to let the join sync before measuring (45)
 *     --rounds <n>    switch-ins measured (6)
 *     --boot-sec <s>  with `--only live-switch,live-boot`, then reload straight
 *                     into the community and measure the cold start (60)
 *     live-idle       with `--only …,live-idle`: then --idle seconds with the
 *                     community open and nothing touched
 *     --offline       after settling, answer every REQ locally: the switch cost
 *                     against what is on disk, with no history paging behind it
 *     live-open-touch with `--only …,live-open-touch`: then a phone-sized touch
 *                     launch into the community's channel list, tapping each of
 *                     --open-channels <a,b,…> (general,announcements,armada,general)
 *                     after --open-wait <s> (8): each frame's header/skeleton/rows
 *     --more-invites <file>  join these too first (one invite per line), so the
 *                     community shares the app with others catching up
 *     --trace         write the app's sync trace for the run to live-trace.log
 *   concord-open-touch  the same taps on the seeded community
 *
 * Offline except `discover`: the seeds go straight into the app's own
 * ArmadaDB through the production writers (`e2e/screenshotSeed.ts`,
 * `e2e/concordSeed.ts`), and the throwaway account has no relays. The seeded
 * community names `wss://relay.invalid`, which the harness answers itself.
 * Nothing is ever published — the account is minted here and never signs
 * anything a relay keeps.
 *
 * Numbers are "CPU" in the sense Chromium's TaskDuration means it: main-thread
 * busy time over wall time. Headless, single-process (`--single-process`: see
 * playwright.config.ts for why some sandboxes need it), and on this machine's
 * cores — compare runs against each other, not against a phone.
 *
 * Output: `perf-reports/<scenario>.json` (full reports) and a summary on
 * stdout. `ARMADA_PERF_PUBLISH_LOG=1` also prints each swallowed publish with
 * its time and relay, to see a republish loop's cadence.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { SourceMapConsumer } from "source-map-js";

import { formatDiff } from "./heap-diff.mjs";
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, nip19, nip44 } from "nostr-tools";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const IDLE_SEC = Number(opt("idle", "120"));
const INVITE = opt("invite", process.env.ARMADA_PERF_INVITE ?? "");
const ONLY = opt("only", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const PORT = 8282;
const ORIGIN = `http://localhost:${PORT}`;
// Outside `dist-perf/`, which every build empties.
const OUT = resolve(root, "perf-reports");
/** Messages in the seeded community's #general. */
const CONCORD_BIG = 3000;

const LIVE = ["live-switch", "live-boot", "live-idle", "live-open-touch", "live-export", "account-hop", "account-storage", "store-fill", "store-seed", "store-boot"];
const wants = (name) => (ONLY.length === 0 && !LIVE.includes(name)) || ONLY.includes(name);

// ─── Build + serve ──────────────────────────────────────────────────────────

if (!flag("skip-build")) {
  console.log(`building (VITE_PROFILE=1${flag("react-timings") ? ", VITE_PROFILE_REACT=1" : ""}, vite.config.perf.ts)…`);
  const r = spawnSync("npx", ["vite", "build", "-l", "error", "-c", "vite.config.perf.ts"], {
    cwd: root,
    stdio: "inherit",
    // `--react-timings`: React's profiling build, for per-component self time.
    // Off by default — its render logging inflates CPU (see vite.config.ts).
    env: { ...process.env, VITE_PROFILE: "1", ...(flag("react-timings") ? { VITE_PROFILE_REACT: "1" } : {}) },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
mkdirSync(OUT, { recursive: true });

const server = spawn("npx", ["vite", "preview", "-c", "vite.config.perf.ts"], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
const stopServer = () => {
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {
    // already gone
  }
};
process.on("exit", stopServer);
process.on("SIGINT", () => process.exit(130));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(ORIGIN);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`preview server never answered on ${ORIGIN}`);
}

// ─── The seeded world ───────────────────────────────────────────────────────

const nowSec = Math.floor(Date.now() / 1000);

function person(name, sk = generateSecretKey()) {
  const pubkey = getPublicKey(sk);
  return { sk, pubkey, npub: nip19.npubEncode(pubkey), name };
}

const LINES = [
  "did that invite link work for you?",
  "yeah im in",
  "ran 6 of us last night with screen share, no drops",
  "ok lets move raid night in there 👍",
  "bet. ill make a channel tonight",
  "check this out https://example.com/some/long/path?with=query",
  "lol",
  "can you send me the map file again, the last one was corrupted somewhere around the second floor",
  "**bold** and _italic_ and `code` all in one line",
  "> quoting what you said earlier\nand replying under it",
  "brb",
  "that emote pack goes hard",
];

/**
 * `peers` conversations; the first is the BIG thread (`bigThread` messages over
 * ~90 days), the rest a handful each. Every conversation has a message from me
 * so it lands in the inbox, not the request tier.
 */
function buildWorld({ peers: peerCount = 40, bigThread = 3000, small = 12, meSk } = {}) {
  const me = person("perf-me", meSk);
  const peers = Array.from({ length: peerCount }, (_, i) => person(`peer${i}`));
  const profiles = [me, ...peers].map((p) => {
    const content = JSON.stringify({ name: p.name, about: `about ${p.name}` });
    const base = { pubkey: p.pubkey, kind: 0, created_at: nowSec - 86400 * 100, tags: [], content };
    return { rumorId: getEventHash(base), pubkey: p.pubkey, createdAt: base.created_at, content };
  });

  const messages = [];
  const dm = (author, other, content, createdAt) => {
    const tags = [["p", author === me ? other.pubkey : me.pubkey]];
    const base = { pubkey: author.pubkey, kind: 14, created_at: createdAt, tags, content };
    messages.push({
      rumorId: getEventHash(base),
      author: author.pubkey,
      peers: [other.pubkey],
      tags,
      content,
      createdAt,
      kind: 14,
    });
  };

  const span = 86400 * 90;
  for (let i = 0; i < bigThread; i++) {
    const author = i % 3 === 0 ? me : peers[0];
    dm(author, peers[0], `${LINES[i % LINES.length]} (#${i})`, nowSec - span + Math.floor((span * i) / bigThread));
  }
  peers.slice(1).forEach((p, pi) => {
    for (let i = 0; i < small; i++) {
      dm(i % 2 ? me : p, p, LINES[(i + pi) % LINES.length], nowSec - 86400 * (pi + 1) + i * 60);
    }
  });
  return { me, peers, payload: { self: me.pubkey, profiles, messages } };
}

// ─── Browser plumbing ───────────────────────────────────────────────────────

// ONE context and ONE page for the whole run: under `--single-process` a
// second browser context kills the browser. Scenarios are separated by full
// reloads instead, which is also what a cold start is.
// `--enable-precise-memory-info`: without it `performance.memory` is bucketed
// and cached, and the in-app heap samples read as a flat line.
const browserArgs = [...(process.env.ARMADA_E2E_SINGLE_PROCESS ? ["--single-process"] : []), "--enable-precise-memory-info"];
// No service worker: chrome-headless-shell has no BadgeService binder, and the
// worker's `clearAppBadge()` gets the renderer killed for a bad IPC message.
const contextOpts = { viewport: { width: 1280, height: 800 }, baseURL: ORIGIN, serviceWorkers: "block" };
/**
 * `--user-data <dir>`: a persistent profile, so IndexedDB and localStorage outlive
 * the run (`store-fill` fills it, `store-boot` measures a copy of it).
 */
const USER_DATA = opt("user-data", "");
const persistent = USER_DATA ? await chromium.launchPersistentContext(resolve(USER_DATA), { ...contextOpts, args: browserArgs }) : undefined;
const browser = persistent ? { close: () => persistent.close() } : await chromium.launch({ args: browserArgs });
const context = persistent ?? (await browser.newContext(contextOpts));
const page = persistent?.pages()[0] ?? (await context.newPage());
/** `--console-log <regex>`: console lines matching it (workers' included), timestamped, into `console.log`. */
const consoleRe = opt("console-log", "") ? new RegExp(opt("console-log", "")) : undefined;
const consoleLines = [];
if (consoleRe) {
  const t0 = Date.now();
  page.on("console", (m) => {
    const text = m.text();
    if (consoleRe.test(text)) consoleLines.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${text}`);
  });
  process.on("exit", () => writeFileSync(resolve(OUT, "console.log"), consoleLines.join("\n") + "\n"));
}
// Every long task since the document started, for boots measured from navigation.
await page.addInitScript(() => {
  window.__perfLongTasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__perfLongTasks.push(Math.round(e.duration));
    }).observe({ type: "longtask", buffered: true });
  } catch { /* unsupported */ }
});

/**
 * `--req-log`: every REQ off the page's sockets with what it brought back, and
 * how much of that this run had already received (before a reload included),
 * so a read that re-downloads stored history shows as such. `reqLog.phase` names
 * the slice the rows are filed under.
 */
const reqLog = { phase: "start", seen: new Map(), rows: new Map() };
if (flag("req-log")) {
  page.on("websocket", (ws) => {
    const host = new URL(ws.url()).host;
    const subs = new Map();
    ws.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" || !payload.startsWith('["REQ"')) return;
      try {
        const [, id, ...filters] = JSON.parse(payload);
        const shape = filters
          .map((f) => {
            const parts = [];
            for (const [k, v] of Object.entries(f)) {
              if (k === "kinds") parts.push(`kinds:${v.join(",")}`);
              else if (Array.isArray(v)) parts.push(`${k}×${v.length}`);
              else if (k === "limit") parts.push(`limit=${v}`);
              else parts.push(k);
            }
            return `{${parts.join(" ")}}`;
          })
          .join(" ");
        const authors = filters.flatMap((f) => f.authors ?? []).map((a) => a.slice(0, 8)).join(",");
        subs.set(id, { key: `${reqLog.phase}|${shape}`, authors });
        const row = reqLog.rows.get(`${reqLog.phase}|${shape}`) ?? { phase: reqLog.phase, shape, reqs: 0, events: 0, again: 0, dup: 0, bytes: 0, againBytes: 0, hosts: new Set(), authors: new Map() };
        row.reqs++;
        row.hosts.add(host);
        row.authors.set(authors, (row.authors.get(authors) ?? 0) + 1);
        reqLog.rows.set(`${reqLog.phase}|${shape}`, row);
      } catch { /* ignore */ }
    });
    ws.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string" || !payload.startsWith('["EVENT"')) return;
      try {
        const [, id, ev] = JSON.parse(payload);
        const sub = subs.get(id);
        const row = sub && reqLog.rows.get(sub.key);
        if (!row) return;
        row.events++;
        row.bytes += payload.length;
        // `again`: received in an earlier phase (stored history read anew); `dup`: this phase, another relay or read.
        const at = reqLog.seen.get(ev.id);
        if (at !== undefined && at !== reqLog.phase) {
          row.again++;
          row.againBytes += payload.length;
        } else if (at !== undefined) row.dup++;
        if (at === undefined) reqLog.seen.set(ev.id, reqLog.phase);
      } catch { /* ignore */ }
    });
  });
}
/** The req log's rows for `phase`, biggest first, as plain JSON. */
function reqLogRows(phase) {
  return [...reqLog.rows.values()]
    .filter((r) => r.phase === phase)
    .sort((a, b) => b.bytes - a.bytes)
    .map((r) => ({
      shape: r.shape,
      reqs: r.reqs,
      events: r.events,
      again: r.again,
      dup: r.dup,
      KB: Math.round(r.bytes / 1024),
      againKB: Math.round(r.againBytes / 1024),
      hosts: [...r.hosts],
      topAuthors: [...r.authors].sort((a, b) => b[1] - a[1]).slice(0, 6),
    }));
}
// `--reduced-motion`: the OS setting; `--app-reduce-motion`: the app's own switch.
if (flag("reduced-motion")) await page.emulateMedia({ reducedMotion: "reduce" });
if (flag("app-reduce-motion")) await context.addInitScript(() => localStorage.setItem("armada:reduce-motion", "1"));
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("crash", () => errors.push("RENDERER CRASHED"));
const cdp = await context.newCDPSession(page);
await cdp.send("Performance.enable");
// Survives navigations within the page, so the warm reload is throttled too.
if (opt("cpu-throttle", "")) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(opt("cpu-throttle", "1")) });

/**
 * Nothing this run does may land on a relay. The throwaway account still
 * behaves like a real one — it syncs read state (kind 30078), registers for
 * push (25742), etc. — so every outbound EVENT is swallowed here and answered
 * with the OK a relay would send, which keeps the client's publish path (and
 * its cost) exactly as it is in the field. Reads pass through untouched.
 */
const swallowed = {};
const harnessStart = Date.now();
/**
 * Once set, every REQ is answered as an empty relay (like `.invalid` below):
 * `live-switch --offline` measures switching against what is already on disk,
 * with no history paging in behind it.
 */
let answerLocally = false;
/**
 * What the `.invalid` relay holds: empty except in `concord-walk`, which hands
 * it a community's whole chat history. Matched on ids/kinds/authors/since/
 * until/limit and single-letter tags, newest first.
 */
let fakeRelayEvents = [];
const fakeRelayReqs = { reqs: 0, events: 0 };
function fakeRelayAnswer(filters) {
  const out = new Map();
  for (const f of filters) {
    const tagFilters = Object.entries(f).filter(([k]) => k.startsWith("#"));
    let evs = fakeRelayEvents.filter(
      (e) =>
        tagFilters.every(([k, vals]) => e.tags.some((t) => t[0] === k.slice(1) && vals.includes(t[1]))) &&
        (!f.ids || f.ids.includes(e.id)) &&
        (!f.kinds || f.kinds.includes(e.kind)) &&
        (!f.authors || f.authors.includes(e.pubkey)) &&
        (f.since === undefined || e.created_at >= f.since) &&
        (f.until === undefined || e.created_at <= f.until),
    );
    evs.sort((a, b) => b.created_at - a.created_at);
    if (f.limit !== undefined) evs = evs.slice(0, f.limit);
    for (const e of evs) out.set(e.id, e);
  }
  return [...out.values()];
}
function notePublish(key, host) {
  swallowed[key] = (swallowed[key] ?? 0) + 1;
  if (process.env.ARMADA_PERF_PUBLISH_LOG) {
    console.log(`  publish +${((Date.now() - harnessStart) / 1000).toFixed(1)}s ${key} → ${host}`);
  }
}
// Publishes are swallowed IN the page, before they reach a socket. Routing a
// live relay's sockets through Playwright instead costs a CDP round trip per
// inbound frame, which a history walk's megabytes turn into most of the
// renderer's CPU — the harness measuring itself.
await page.exposeFunction("__armadaHarnessPublish", notePublish);
// `--listener-sites`: every listener added to any EventTarget (AbortSignals and
// sockets included, which no DOM walk finds), by the call site that added it, so
// an idle window can say which site's live listeners grew. Targets are held
// weakly; a listener goes when it is removed, its `signal` aborts or its target
// is collected. `once` listeners are left out: they go when they fire.
if (flag("listener-sites")) {
  await context.addInitScript(() => {
    const proto = EventTarget.prototype;
    const add = proto.addEventListener;
    const remove = proto.removeEventListener;
    const recs = new WeakMap();
    const refs = [];
    const captureOf = (opts) => (typeof opts === "boolean" ? opts : Boolean(opts && opts.capture));
    const siteOf = () =>
      (new Error().stack || "").split("\n").slice(3, 7).map((l) => l.trim().replace(/^at /, "")).join(" < ");
    proto.addEventListener = function (type, fn, opts) {
      try {
        if (fn && !(opts && typeof opts === "object" && opts.once)) {
          let byType = recs.get(this);
          if (!byType) {
            byType = new Map();
            recs.set(this, byType);
            refs.push(new WeakRef(this));
          }
          const key = `${type}${captureOf(opts) ? "|capture" : ""}`;
          let fns = byType.get(key);
          if (!fns) byType.set(key, (fns = new Map()));
          if (!fns.has(fn)) {
            fns.set(fn, siteOf());
            const signal = opts && typeof opts === "object" ? opts.signal : undefined;
            if (signal) add.call(signal, "abort", () => fns.delete(fn), { once: true });
          }
        }
      } catch { /* the census never breaks the app */ }
      return add.call(this, type, fn, opts);
    };
    proto.removeEventListener = function (type, fn, opts) {
      try {
        recs.get(this)?.get(`${type}${captureOf(opts) ? "|capture" : ""}`)?.delete(fn);
      } catch { /* as above */ }
      return remove.call(this, type, fn, opts);
    };
    window.__armadaListenerSites = () => {
      const sites = {};
      let live = 0;
      for (let i = refs.length - 1; i >= 0; i--) {
        const target = refs[i].deref();
        if (!target) {
          refs.splice(i, 1);
          continue;
        }
        const name = target.constructor?.name ?? "?";
        for (const [key, fns] of recs.get(target) ?? []) {
          for (const site of fns.values()) {
            const k = `${name} ${key} @ ${site}`;
            sites[k] = (sites[k] ?? 0) + 1;
            live++;
          }
        }
      }
      // Sockets by host and state: a closed one still alive is held by something.
      const sockets = {};
      for (const ref of refs) {
        const target = ref.deref();
        if (!(target instanceof WebSocket)) continue;
        const k = `${new URL(target.url).host} ${["connecting", "open", "closing", "closed"][target.readyState]}`;
        sockets[k] = (sockets[k] ?? 0) + 1;
      }
      return { live, sites, sockets };
    };
  });
}
await context.addInitScript(() => {
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data === "string" && data.startsWith('["EVENT"')) {
      try {
        const event = JSON.parse(data)[1];
        const d = event.tags?.find((t) => t[0] === "d")?.[1];
        window.__armadaHarnessPublish?.(d === undefined ? String(event.kind) : `${event.kind}:${d}`, new URL(this.url).host);
        const ok = JSON.stringify(["OK", event.id, true, ""]);
        setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: ok })), 0);
      } catch {
        // not an event: drop it all the same
      }
      return;
    }
    return send.call(this, data);
  };
});
// Only the `.invalid` relay is routed, unless `--offline` will answer every REQ.
const routed = flag("offline") ? /^wss?:\/\// : /^wss?:\/\/[^/]*\.invalid(?:[:/]|$)/;
await page.routeWebSocket(routed, (ws) => {
  // The seeded community names `wss://relay.invalid`: answer it here as an
  // empty relay (EOSE for every REQ) rather than dialing nothing and leaving
  // its reads to time out.
  const fake = /\.invalid(?:[:/]|$)/.test(new URL(ws.url()).hostname + "/");
  const server = fake ? null : ws.connectToServer();
  ws.onMessage((msg) => {
    if ((fake || answerLocally) && typeof msg === "string" && msg.startsWith('["REQ"')) {
      try {
        const [, sub, ...filters] = JSON.parse(msg);
        const events = fake && !answerLocally ? fakeRelayAnswer(filters) : [];
        fakeRelayReqs.reqs++;
        fakeRelayReqs.events += events.length;
        for (const e of events) ws.send(JSON.stringify(["EVENT", sub, e]));
        ws.send(JSON.stringify(["EOSE", sub]));
      } catch {
        // malformed REQ: nothing to answer
      }
      return;
    }
    if (typeof msg === "string" && msg.startsWith('["EVENT"')) {
      try {
        const event = JSON.parse(msg)[1];
        const d = event.tags?.find((t) => t[0] === "d")?.[1];
        notePublish(d === undefined ? String(event.kind) : `${event.kind}:${d}`, new URL(ws.url()).host);
        ws.send(JSON.stringify(["OK", event.id, true, ""]));
        return;
      } catch {
        return;
      }
    }
    server?.send(msg);
  });
  server?.onMessage((msg) => ws.send(msg));
});

// `concord-many`: when the page SENT each kind-1059 REQ, on the boot timeline's clock; the
// harness relay's own log lags whenever its answers are backed up. Registered after the
// route, so it wraps the WebSocket routed sockets are made of as well as the native one.
await context.addInitScript(() => {
  for (const proto of new Set([WebSocket.prototype, Object.getPrototypeOf(WebSocket.prototype)])) {
    const own = Object.getOwnPropertyDescriptor(proto, "send");
    if (!own || typeof own.value !== "function") continue;
    const send = own.value;
    proto.send = function (data) {
      if (typeof data === "string" && data.startsWith('["REQ"')) {
        try {
          const [, , ...filters] = JSON.parse(data);
          for (const f of filters) {
            if (f.kinds?.includes(1059) && f.authors) {
              (window.__armadaReqLog ??= []).push({ t: Math.round(performance.now()), live: f.limit === undefined, authors: f.authors });
            }
          }
        } catch {
          // not ours to judge
        }
      }
      return send.call(this, data);
    };
  }
});

/**
 * `concord-many`'s relay: every `*.invalid` socket is answered inside the page from the
 * events the harness serves at `/__armada-fake-relay.json` (fetched once per page load),
 * one message per task as a socket delivers them; publishes get an OK. Only while
 * `perf-inpage-relay` is set, so other scenarios keep the routed relay.
 */
function installInPageRelay() {
  if (localStorage.getItem("perf-inpage-relay") !== "1") return;
  const SLOW_MS = 3_000;
  const Native = window.WebSocket;
  let db;
  const load = () =>
    (db ??= fetch("/__armada-fake-relay.json")
      .then((r) => r.json())
      .then((events) => {
        const byAuthor = new Map();
        for (const e of events) {
          if (!byAuthor.has(e.pubkey)) byAuthor.set(e.pubkey, []);
          byAuthor.get(e.pubkey).push(e);
        }
        return { events, byAuthor };
      }));
  const matches = (e, f) =>
    (!f.ids || f.ids.includes(e.id)) &&
    (!f.authors || f.authors.includes(e.pubkey)) &&
    (!f.kinds || f.kinds.includes(e.kind)) &&
    (f.since === undefined || e.created_at >= f.since) &&
    (f.until === undefined || e.created_at <= f.until) &&
    Object.entries(f)
      .filter(([k]) => k.startsWith("#"))
      .every(([k, vals]) => e.tags.some((t) => t[0] === k.slice(1) && vals.includes(t[1])));
  const answer = ({ events, byAuthor }, filters) => {
    const out = new Map();
    for (const f of filters) {
      const pool = f.authors ? f.authors.flatMap((a) => byAuthor.get(a) ?? []) : events;
      let evs = pool.filter((e) => matches(e, f));
      evs.sort((a, b) => b.created_at - a.created_at);
      if (f.limit !== undefined) evs = evs.slice(0, f.limit);
      for (const e of evs) out.set(e.id, e);
    }
    return [...out.values()];
  };
  /** Open sockets, for `__armadaRelayPush`. */
  const sockets = new Set();
  /** Deliver `events` live, as a relay does to its open subscriptions, and keep them for later REQs. */
  window.__armadaRelayPush = async (events) => {
    const d = await load();
    for (const e of events) {
      d.events.push(e);
      if (!d.byAuthor.has(e.pubkey)) d.byAuthor.set(e.pubkey, []);
      d.byAuthor.get(e.pubkey).push(e);
    }
    for (const socket of sockets) {
      for (const [sub, filters] of socket.subs) {
        for (const e of events) if (filters.some((f) => matches(e, f))) socket.reply(["EVENT", sub, e]);
      }
    }
  };
  class InPageRelay extends EventTarget {
    constructor(url) {
      super();
      this.subs = new Map();
      sockets.add(this);
      Object.assign(this, { url, readyState: 0, protocol: "", extensions: "", binaryType: "blob", bufferedAmount: 0 });
      Object.assign(this, { onopen: null, onmessage: null, onclose: null, onerror: null });
      void load().then(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.emit(new Event("open"));
      });
    }
    emit(ev) {
      this.dispatchEvent(ev);
      this[`on${ev.type}`]?.call(this, ev);
    }
    reply(msg) {
      // `slow.invalid` answers late, as a distant or loaded relay does.
      const delay = new URL(this.url).hostname.startsWith("slow.") ? SLOW_MS : 0;
      setTimeout(() => {
        if (this.readyState === 1) this.emit(new MessageEvent("message", { data: JSON.stringify(msg) }));
      }, delay);
    }
    send(data) {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg[0] === "REQ") {
        const [, sub, ...filters] = msg;
        this.subs.set(sub, filters);
        for (const f of filters) {
          if (f.kinds?.includes(1059) && f.authors) {
            (window.__armadaReqLog ??= []).push({ t: Math.round(performance.now()), live: f.limit === undefined, authors: f.authors, since: f.since });
          }
        }
        void load().then((d) => {
          for (const e of answer(d, filters)) this.reply(["EVENT", sub, e]);
          this.reply(["EOSE", sub]);
        });
      } else if (msg[0] === "EVENT") {
        this.reply(["OK", msg[1].id, true, ""]);
      } else if (msg[0] === "CLOSE") {
        this.subs.delete(msg[1]);
      }
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      sockets.delete(this);
      setTimeout(() => this.emit(new CloseEvent("close", { code, reason, wasClean: true })), 0);
    }
  }
  // From the document's start, as a real relay is up before anyone dials it.
  void load();
  for (const [k, v] of Object.entries({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })) {
    InPageRelay[k] = v;
    InPageRelay.prototype[k] = v;
  }
  window.WebSocket = new Proxy(Native, {
    construct(target, args, newTarget) {
      try {
        if (new URL(String(args[0])).hostname.endsWith(".invalid")) return new InPageRelay(String(args[0]));
      } catch {
        // not a URL: the native constructor says so
      }
      return Reflect.construct(target, args, newTarget);
    },
  });
}

/**
 * `concord-many`: when text first appears in `<main>`, by a MutationObserver from the
 * document's start, so the time is the DOM change's own (polling over CDP, or a
 * watcher installed by `page.evaluate`, arrives late on a busy boot).
 */
function installWatch() {
  const raw = localStorage.getItem("perf-watch");
  if (!raw) return;
  const { paint, missed, root = "main" } = JSON.parse(raw);
  const seen = (window.__armadaSeen = {});
  const observer = new MutationObserver(() => {
    const text = document.querySelector(root)?.textContent;
    if (!text) return;
    const now = Math.round(performance.now());
    if (seen.paint === undefined && text.includes(paint)) seen.paint = now;
    if (missed && seen.missed === undefined && text.includes(missed)) seen.missed = now;
    // A message that leaves the view once shown is a flicker the reader sees.
    else if (missed && seen.missed !== undefined && !text.includes(missed) && seen.missedLost === undefined) seen.missedLost = now;
  });
  observer.observe(document, { childList: true, subtree: true, characterData: true });
}

/** What the in-page relay serves (`/__armada-fake-relay.json`). */
let relayBody = "[]";
let inPageInstalled = false;
/** Install the in-page relay and the DOM watcher, once for the run; each acts only while its localStorage flag is set. */
async function installInPageScripts() {
  if (inPageInstalled) return;
  inPageInstalled = true;
  await page.route("**/__armada-fake-relay.json", (route) => route.fulfill({ contentType: "application/json", body: relayBody }));
  await context.addInitScript(installInPageRelay);
  await context.addInitScript(installWatch);
}

/** Errors raised since `mark` (an index into `errors`). */
const errorsSince = (mark) => errors.slice(mark);

/** Log `who` in as an nsec account, the way the login dialog leaves storage. */
async function login(who) {
  const loginJson = JSON.stringify([
    {
      id: `nsec:${who.pubkey}`,
      type: "nsec",
      pubkey: who.pubkey,
      createdAt: new Date().toISOString(),
      data: { nsec: nip19.nsecEncode(who.sk) },
    },
  ]);
  await page.evaluate(
    ([json, pk]) => {
      localStorage.setItem("armada:login", json);
      localStorage.setItem("armada:active-pubkey", pk);
      // Skip the one-time "restore your setup" interstitial (best-effort; the
      // scenarios also dismiss it whenever it shows).
      localStorage.setItem(`armada:relay-prompt-shown:${pk}`, "1");
    },
    [loginJson, who.pubkey],
  );
}

async function metrics(cdp) {
  const { metrics: list } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
}

/** Heap after a forced full GC: the floor, which is what a leak raises. */
async function heapFloorMB(cdp) {
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  const m = await metrics(cdp);
  return Math.round((m.JSHeapUsedSize / 1048576) * 10) / 10;
}

/** A heap snapshot into `perf-reports/<name>`, for DevTools → Memory → load. */
async function writeHeapSnapshot(cdp, name) {
  const chunks = [];
  const onChunk = ({ chunk }) => chunks.push(chunk);
  cdp.on("HeapProfiler.addHeapSnapshotChunk", onChunk);
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  cdp.off("HeapProfiler.addHeapSnapshotChunk", onChunk);
  writeFileSync(resolve(OUT, name), chunks.join(""));
}

/**
 * Everything a leak raises, after a forced GC: JS heap, DOM nodes, listeners,
 * and the page's own census (query cache and registered module caches).
 */
async function memoryFloor(cdp) {
  const heapMB = await heapFloorMB(cdp);
  const m = await metrics(cdp);
  const census = await page.evaluate(() => window.__armadaPerf.memory?.());
  return { heapMB, domNodes: m.Nodes, listeners: m.JSEventListeners, documents: m.Documents, census };
}

/** Least-squares slope of `ys` per step: growth per round, robust to one noisy round. */
function slope(ys) {
  const n = ys.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  ys.forEach((y, x) => {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  });
  return Math.round((num / den) * 1000) / 1000;
}

/** Per census line, first → last value, for the lines that moved. */
function censusGrowth(first, last) {
  const out = {};
  const pairs = (c) => ({
    ...Object.fromEntries((c?.queries ?? []).map((q) => [`query ${q.family}`, q.queries])),
    ...Object.fromEntries((c?.queries ?? []).map((q) => [`queryKB ${q.family}`, q.dataKB])),
    ...Object.fromEntries(Object.entries(c?.probes ?? {}).map(([k, v]) => [`probe ${k}`, v])),
    "queries (all)": c?.queryTotals?.queries ?? 0,
    "queries unobserved": c?.queryTotals?.unobserved ?? 0,
    "query data KB": c?.queryTotals?.dataKB ?? 0,
    "live intervals": c?.liveIntervals ?? 0,
    "open sockets": c?.openSockets ?? 0,
  });
  const a = pairs(first);
  const b = pairs(last);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if ((b[k] ?? 0) !== (a[k] ?? 0)) out[k] = `${a[k] ?? 0} → ${b[k] ?? 0}`;
  }
  return Object.fromEntries(Object.entries(out).sort((x, y) => {
    const d = (s) => { const [p, q] = s.split(" → ").map(Number); return q - p; };
    return d(y[1]) - d(x[1]);
  }));
}

/** Diff two snapshots in a child (they parse to GBs), writing `<name>.txt` and returning the parsed diff. */
function runHeapDiff(early, late, name) {
  const json = resolve(OUT, `${name}.json`);
  const r = spawnSync(process.execPath, ["--max-old-space-size=8192", resolve(root, "scripts/heap-diff.mjs"), resolve(OUT, early), resolve(OUT, late), "--json", json], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) return { error: (r.stderr || "").slice(-2000) };
  writeFileSync(resolve(OUT, `${name}.txt`), r.stdout);
  return JSON.parse(readFileSync(json, "utf8"));
}

/** Main-thread cost between two metric snapshots, as a share of wall time. */
function cost(a, b, wallSec) {
  const pct = (k) => Math.round(((b[k] - a[k]) / wallSec) * 1000) / 10;
  return {
    wallSec: Math.round(wallSec),
    cpuPct: pct("TaskDuration"),
    scriptPct: pct("ScriptDuration"),
    layoutPct: pct("LayoutDuration"),
    stylePct: pct("RecalcStyleDuration"),
    layouts: b.LayoutCount - a.LayoutCount,
    styleRecalcs: b.RecalcStyleCount - a.RecalcStyleCount,
    heapMB: Math.round((b.JSHeapUsedSize / 1048576) * 10) / 10,
    domNodes: b.Nodes,
    listeners: b.JSEventListeners,
  };
}

/** Dismiss the "restore your setup" interstitial whenever it shows. */
async function dismissRestore(page) {
  const skip = page.getByText("Skip for now");
  if (await skip.isVisible().catch(() => false)) {
    await skip.click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
  }
}

async function until(page, predicate, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await dismissRestore(page);
    if (await predicate().catch(() => false)) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

const perfReady = (page) => page.waitForFunction(() => window.__armadaPerf?.json, null, { timeout: 60_000 });
const report = async (page) => JSON.parse(await page.evaluate(() => window.__armadaPerf.json()));
const resetCounters = (page) => page.evaluate(() => window.__armadaPerf.reset());

/**
 * CPU seconds (user + system) of the browser and every descendant, by
 * Chromium `--type=` (renderer, gpu-process, utility, browser). Linux only;
 * null elsewhere. Unlike TaskDuration this includes raster, compositing and
 * GPU work, which is where animated media costs on a machine without a GPU.
 */
function processCpuSec() {
  // Playwright spawns Chromium as our child; the preview server is one too, so
  // only Chromium binaries are counted.
  const rootPid = process.pid;
  if (process.platform !== "linux") return null;
  const procs = new Map();
  for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // comm may contain spaces/parens: fields resume after the last ")".
      const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      const type = /--type=([\w-]+)/.exec(cmd)?.[1] ?? "browser";
      const chrome = /chrom/i.test(cmd.split("\0")[0]);
      procs.set(Number(pid), { ppid: Number(f[1]), ticks: Number(f[11]) + Number(f[12]), type, chrome });
    } catch {
      // exited mid-walk
    }
  }
  const inTree = (pid) => {
    for (let p = pid, n = 0; p > 1 && n < 64; p = procs.get(p)?.ppid ?? 0, n++) if (p === rootPid) return true;
    return false;
  };
  const byType = {};
  for (const [pid, p] of procs) if (p.chrome && pid !== rootPid && inTree(pid)) byType[p.type] = (byType[p.type] ?? 0) + p.ticks / 100;
  return byType;
}

/** Per process type, CPU between two `processCpuSec()` readings as % of one core. */
function processCost(a, b, wallSec) {
  if (!a || !b) return undefined;
  const out = {};
  let total = 0;
  for (const k of Object.keys(b)) {
    const d = b[k] - (a[k] ?? 0);
    total += d;
    out[k] = Math.round((d / wallSec) * 1000) / 10;
  }
  return { totalPct: Math.round((total / wallSec) * 1000) / 10, ...out };
}

/** Measure `seconds` of whatever the page is doing, with fresh counters. */
async function measureIdle(page, cdp, seconds) {
  const sitesBefore = flag("listener-sites") ? await listenerSites(cdp) : undefined;
  await resetCounters(page);
  const a = await metrics(cdp);
  const pa = processCpuSec();
  const t = Date.now();
  // Whole-process CPU per 30s slice: shows whether background work winds down.
  const series = [];
  // Event listeners per 30s slice: a count that climbs while nothing happens is a leak.
  const listenerSeries = [a.JSEventListeners];
  let prev = pa;
  for (let left = seconds * 1000; left > 0; left -= 30_000) {
    const step = Math.min(30_000, left);
    await page.waitForTimeout(step);
    const now = processCpuSec();
    series.push(processCost(prev, now, step / 1000)?.totalPct);
    listenerSeries.push((await metrics(cdp)).JSEventListeners);
    prev = now;
  }
  const b = await metrics(cdp);
  const wall = (Date.now() - t) / 1000;
  const heapFloor = await heapFloorMB(cdp);
  const listenersAfterGc = (await metrics(cdp)).JSEventListeners;
  const sites = sitesBefore && listenerSiteGrowth(sitesBefore, await listenerSites(cdp));
  if (sites) {
    console.log(`  live listeners by --listener-sites: ${sites.live}; grew at:`);
    for (const line of sites.grew.slice(0, 15)) console.log(`    ${line}`);
    console.log(`  sockets alive before ${JSON.stringify(sites.socketsBefore)}\n  sockets alive after  ${JSON.stringify(sites.socketsAfter)}`);
  }
  // What the caches hold at the end, against their budgets.
  const census = await page.evaluate(() => window.__armadaPerf.memory?.()).catch(() => undefined);
  return { ...cost(a, b, wall), processPct: processCost(pa, processCpuSec(), wall), processPctPer30s: series, listenersPer30s: listenerSeries, listenersAfterGc, heapFloorMB: heapFloor, census, ...(sites ? { listenerSites: sites } : {}) };
}

/** `--listener-sites`: the page's live listeners by the site that added them, after a full GC. */
async function listenerSites(cdp) {
  await heapFloorMB(cdp);
  return page.evaluate(() => window.__armadaListenerSites());
}

/** Sites whose live listeners grew between two censuses, resolved through the build's sourcemaps. */
function listenerSiteGrowth(before, after) {
  const grew = Object.entries(after.sites)
    .map(([site, n]) => [site, n - (before.sites[site] ?? 0)])
    .filter(([, d]) => d > 0)
    .sort((x, y) => y[1] - x[1])
    .map(([site, d]) => `+${d} ${resolveSite(site)}`);
  return { live: after.live, liveBefore: before.live, grew, socketsBefore: before.sockets, socketsAfter: after.sockets };
}

const sourceMaps = new Map();
/** `fn (http://…/assets/x.js:1:234)` frames in a site, as the source positions they were built from. */
function resolveSite(site) {
  return site.replace(/\(?(?:https?:\/\/[^/]+)?\/assets\/([^:]+):(\d+):(\d+)\)?/g, (whole, file, line, col) => {
    let map = sourceMaps.get(file);
    if (map === undefined) {
      try {
        map = new SourceMapConsumer(JSON.parse(readFileSync(resolve(root, "dist-perf/assets", `${file}.map`), "utf8")));
      } catch {
        map = null;
      }
      sourceMaps.set(file, map);
    }
    const pos = map?.originalPositionFor({ line: Number(line), column: Number(col) - 1 });
    return pos?.source ? `(${pos.source.replace(/^.*?\/(src|node_modules)\//, "$1/")}:${pos.line})` : whole;
  });
}

/** Router navigation without a reload: what clicking a conversation does. */
const softNavigate = (page, path) =>
  page.evaluate((p) => {
    history.pushState({}, "", p);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);

/**
 * Phone-sized with touch: load `root` (a community's channel list), then tap each of
 * `names` in turn from the list, going Back between them. Records each frame's state
 * for 12 s after a tap as `title|skel|rows|composer` transitions, ms after the tap.
 */
async function touchOpens(page, cdp, root, names, { firstWaitMs = 8000 } = {}) {
  await page.setViewportSize({ width: 412, height: 915 });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const tapOn = async (loc) => {
    const box = await loc.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const opens = [];
  const bootAt = Date.now();
  for (const [round, name] of names.entries()) {
    if (round === 0) await page.goto(root);
    else await tapOn(page.locator("main header button[aria-label]").first());
    const link = page.getByText(name, { exact: true }).first();
    await link.waitFor({ state: "visible", timeout: 90_000 });
    const listedMs = round === 0 ? Date.now() - bootAt : undefined;
    await page.waitForTimeout(round === 0 ? firstWaitMs : 1500);
    await page.evaluate(() => {
      window.__openStates = [];
      const t0 = performance.now();
      let last = "";
      const tick = () => {
        const header = document.querySelector("main header h1");
        const title = header?.textContent ?? "-";
        const skel = document.querySelectorAll("main .animate-pulse").length;
        const rows = document.querySelectorAll("main [data-scroll-anchor]").length;
        const composer = document.querySelectorAll("main textarea").length;
        const s = `${title}|skel=${skel}|rows=${rows}|composer=${composer}`;
        if (s !== last) window.__openStates.push(`${Math.round(performance.now() - t0)} ${s}`);
        last = s;
        if (performance.now() - t0 < 12_000) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await tapOn(link);
    await page.waitForTimeout(12_500);
    const states = await page.evaluate(() => window.__openStates);
    console.log(`  ${name}${listedMs !== undefined ? ` (list up ${listedMs}ms after load)` : ""}: ${states.join("  →  ")}`);
    opens.push({ name, listedMs, states });
  }
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await page.setViewportSize({ width: 1280, height: 800 });
  return opens;
}

const results = {};

function save(name, data) {
  // Publishes the client attempted during this scenario (all swallowed).
  data = { ...data, published: { ...swallowed } };
  for (const k of Object.keys(swallowed)) delete swallowed[k];
  results[name] = data;
  writeFileSync(resolve(OUT, `${name}.json`), JSON.stringify(data, null, 2));
}

/** The parts of a runtime report worth reading in a summary. */
function digest(r) {
  const rt = r.runtime;
  return {
    longFrames: `${rt.frames.count} (${rt.frames.totalMs}ms, blocking ${rt.frames.blockingMs}ms, max ${rt.frames.maxMs}ms)`,
    commitsPerMin: rt.react.commitsPerMin,
    topRenders: rt.react.components.slice(0, 8).map((c) => `${c.name} ×${c.renders + c.mounts} (${c.selfMs}ms)${c.why ? ` why: ${c.why}` : ""}`),
    topScripts: rt.frames.scripts.slice(0, 5).map((s) => `${s.totalMs}ms ×${s.count} ${s.site}`),
    timers: `setTimeout ${rt.timers.setTimeoutPerSec}/s, rAF ${rt.timers.rafPerSec}/s, ${rt.timers.liveIntervals.length} live intervals`,
    busyIntervals: rt.timers.liveIntervals
      .filter((i) => i.fires > 0 && i.ms < 5000)
      .slice(0, 6)
      .map((i) => `${i.ms}ms ×${i.fires} ${i.site}`),
    rafSites: rt.timers.rafSites.slice(0, 3).map((s) => `~${s.estCalls} ${s.site}`),
    timeoutSites: rt.timers.timeoutSites.slice(0, 5).map((s) => `~${s.estCalls} ${s.site}`),
    animations: rt.animations.map((a) => `${a.name} ×${a.count} on ${a.target}`),
    relays: rt.relays.slice(0, 6).map(
      (x) => `${x.url} open=${x.open}/${x.opened} subs=${x.liveSubs} (peak ${x.peakSubs}) reqs=${x.reqs} ev=${x.events} in=${Math.round(x.bytesIn / 1024)}KB`,
    ),
    reqShapes: rt.reqShapes.slice(0, 6).map((s) => `${s.reqs} REQ, ${s.events} ev: ${s.shape}`),
    queries: (rt.queries ?? []).slice(0, 8).map((q) => `${q.fetches} fetch / ${q.updates} update / ${q.observers} obs: ${q.family}`),
    topStorage: r.boot.aggregates.slice(0, 6).map((a) => `${Math.round(a.total)}ms ×${a.count} ${a.label}`),
  };
}

/**
 * Sampling CPU profile of `fn`, reduced to the top self-time functions
 * (name + file:line, names kept by the profile build). `--cpu-profile` only:
 * the sampler's own overhead would skew every other number in the run.
 */
async function cpuProfile(name, fn) {
  if (!flag("cpu-profile")) return { result: await fn(), hot: undefined };
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  const result = await fn();
  const { profile } = await cdp.send("Profiler.stop");
  // The raw profile too, for call trees (DevTools → Performance → load).
  writeFileSync(resolve(OUT, `${name}.cpuprofile`), JSON.stringify(profile));
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const dt = new Map();
  profile.samples.forEach((id, i) => dt.set(id, (dt.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
  const self = new Map();
  for (const [id, us] of dt) {
    const { functionName, url, lineNumber, columnNumber } = byId.get(id).callFrame;
    // The hashed name and column are kept so a site resolves through the
    // build's sourcemaps (`dist-perf/assets/*.map`): a minified chunk is line 1.
    const file = url.replace(/^.*\/assets\//, "");
    const key = `${functionName || "(anonymous)"} ${file}:${lineNumber + 1}:${columnNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + us);
  }
  const hot = [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([fn, us]) => `${Math.round(us / 1000)}ms ${fn}`);
  return { result, hot };
}

/**
 * Where the page's event listeners are: per event type, and per element (tag
 * + first class) for the heaviest holders. Uses the DevTools command-line
 * `getEventListeners`, so it walks every element — harness-only, and run
 * after a scenario's measurement, never inside one.
 */
async function listenerCensus() {
  const { result } = await cdp.send("Runtime.evaluate", {
    includeCommandLineAPI: true,
    returnByValue: true,
    expression: `(() => {
      const byType = {}, byElement = {};
      let total = 0;
      const targets = [window, document, ...document.querySelectorAll("*")];
      for (const el of targets) {
        const ls = getEventListeners(el);
        let n = 0;
        for (const [type, list] of Object.entries(ls)) { byType[type] = (byType[type] || 0) + list.length; n += list.length; }
        if (!n) continue;
        total += n;
        const name = el === window ? "window" : el === document ? "document" : el.tagName.toLowerCase() + (el.classList[0] ? "." + el.classList[0] : "");
        byElement[name] = (byElement[name] || 0) + n;
      }
      const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 12);
      return { total, byType: top(byType), byElement: top(byElement) };
    })()`,
  });
  // JSEventListeners also counts non-DOM targets (AbortSignals, IDB requests,
  // media queries) that no census can enumerate; after a full GC, what remains
  // is held, not garbage.
  await heapFloorMB(cdp);
  return { ...result.value, jsListenersAfterGc: (await metrics(cdp)).JSEventListeners };
}

/**
 * Scroll the open timeline to its top 40 times, 750ms apart — each one asks it
 * for older history. Returns the rendered row count after each step.
 */
async function scrollBack() {
  const steps = [];
  for (let i = 0; i < 40; i++) {
    const rows = await page.evaluate(() => {
      const row = document.querySelector("[data-scroll-anchor]");
      let el = row?.parentElement ?? null;
      while (el && !(el.scrollHeight > el.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) {
        el = el.parentElement;
      }
      if (!el) return null;
      el.scrollTop = 0;
      return document.querySelectorAll("[data-scroll-anchor]").length;
    });
    steps.push(rows);
    await page.waitForTimeout(750);
  }
  return steps;
}

// ─── Scenarios ──────────────────────────────────────────────────────────────

/** The real account in ARMADA_PERF_NSEC (never read from a file here), or undefined. */
function accountFromEnv() {
  const secret = process.env.ARMADA_PERF_NSEC ?? "";
  if (!secret) return undefined;
  const sk = secret.startsWith("nsec1") ? nip19.decode(secret).data : Uint8Array.from(Buffer.from(secret, "hex"));
  return { sk, pubkey: getPublicKey(sk) };
}

/**
 * Sign `who` in and let the account sync for --settle seconds. From the seed page,
 * which doesn't run the app: a booting app saves its own empty login list over one
 * written under it. Publishes are swallowed in the page like every scenario's.
 */
async function signInAndSettle(who) {
  await page.goto("/e2e/screenshotSeed.html");
  await login(who);
  await page.goto("/");
  await perfReady(page);
  const settleSec = Number(opt("settle", "60"));
  console.log(`  settling ${settleSec}s (first sync of the account)`);
  await page.waitForTimeout(settleSec * 1000);
  const stored = await page.evaluate(() => (localStorage.getItem("armada:login") ?? "").length).catch(() => -1);
  if (stored <= 2) console.log(`  ⚠ not signed in after settling (at ${new URL(page.url()).pathname})`);
}

/** The ArmadaDB KV and localStorage, sized per key prefix (two segments under `folded:`). */
function storageByPrefix() {
  return page.evaluate(async () => {
    const out = {};
    const add = (where, key, bytes) => {
      const parts = key.split(":");
      const prefix = `${where} ${parts[0] === "folded" || parts[0] === "armada" ? parts.slice(0, 2).join(":") : parts[0]}`;
      const row = (out[prefix] ??= { keys: 0, bytes: 0 });
      row.keys++;
      row.bytes += bytes;
    };
    const sizeOf = (v) => {
      if (typeof v === "string") return v.length * 2;
      if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v.byteLength;
      try {
        return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Map ? [...x] : x instanceof Set ? [...x] : x))?.length ?? 0;
      } catch {
        return 0;
      }
    };
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) add("ls", key, (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2);
    }
    const name = (await indexedDB.databases()).map((d) => d.name).find((n) => n?.endsWith(":kv"));
    if (name) {
      const db = await new Promise((ok, fail) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => ok(req.result);
        req.onerror = () => fail(req.error);
      });
      await new Promise((done) => {
        const req = db.transaction("kv").objectStore("kv").openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return done();
          add("kv", String(cursor.key), String(cursor.key).length * 2 + sizeOf(cursor.value));
          cursor.continue();
        };
        req.onerror = () => done();
      });
      db.close();
    }
    return out;
  });
}


await waitForServer();
/**
 * `--account <file>`: the throwaway account's secret key (hex), made on first use, so
 * a persistent profile is opened as the account that filled it. Never a real key.
 */
const ACCOUNT_FILE = opt("account", "");
let accountSk;
if (ACCOUNT_FILE) {
  let skHex;
  try { skHex = readFileSync(ACCOUNT_FILE, "utf8").trim(); } catch { /* made below */ }
  if (!skHex) {
    skHex = Buffer.from(generateSecretKey()).toString("hex");
    writeFileSync(ACCOUNT_FILE, skHex + "\n", { mode: 0o600 });
  }
  accountSk = Uint8Array.from(Buffer.from(skHex, "hex"));
}
const world = buildWorld({ meSk: accountSk });
/** A persistent profile seeds its DMs once; later runs open what is there. */
const STORE_MARK = USER_DATA ? resolve(USER_DATA, "armada-perf-store.json") : "";
const storeMark = () => {
  try { return JSON.parse(readFileSync(STORE_MARK, "utf8")); } catch { return undefined; }
};
const big = world.peers[0];

const lastBig = `${LINES[(3000 - 1) % LINES.length]} (#2999)`;
const bigVisible = () => page.getByText(lastBig, { exact: false }).last().isVisible();

try {
  if (wants("landing")) {
    console.log(`\n▶ landing (logged out, ${IDLE_SEC}s idle)`);
    const mark = errors.length;
    await page.goto("/");
    await perfReady(page);
    await page.waitForTimeout(5000);
    const idle = await measureIdle(page, cdp, IDLE_SEC);
    save("landing", { idle, errors: errorsSince(mark), report: await report(page) });
  }

  if (wants("account-hop")) {
    // A real account (ARMADA_PERF_NSEC, never read from a file here) hopping between two
    // of its rail communities, named by --hop-names "A,B". Publishes are swallowed in the
    // page like every scenario's, and the context is ephemeral.
    const who = accountFromEnv();
    const names = opt("hop-names", "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!who || names.length < 2) {
      console.log("\n▶ account-hop skipped: set ARMADA_PERF_NSEC and pass --hop-names 'A,B'");
    } else {
      console.log(`\n▶ account-hop as ${nip19.npubEncode(who.pubkey).slice(0, 16)}… between ${names.join(" ↔ ")}`);
      const mark = errors.length;
      await signInAndSettle(who);
      const railButton = (name) => page.locator(`[aria-label="${name.replace(/"/g, '\\"')}"]`).first();
      /** Click a rail community; ms until its own timeline rows paint, and the long tasks meanwhile. */
      const hop = (name) =>
        page.evaluate((label) => new Promise((done) => {
          const before = location.pathname;
          const busy = [];
          const obs = new PerformanceObserver((list) => { for (const e of list.getEntries()) busy.push(Math.round(e.duration)); });
          obs.observe({ type: "longtask" });
          const target = document.querySelector(`[aria-label="${CSS.escape(label)}"]`);
          const start = performance.now();
          target?.click();
          let shown = -1;
          const check = () => {
            const now = performance.now();
            const moved = location.pathname !== before;
            if (shown < 0 && moved && document.querySelector("main [data-scroll-anchor]")) shown = Math.round(now - start);
            if ((shown >= 0 && now - start > shown + 1500) || now - start > 20_000) {
              obs.disconnect();
              done({ to: label, path: location.pathname.slice(0, 12), shownMs: shown, busyMs: busy.reduce((a, b) => a + b, 0), longTasks: busy.length, maxTaskMs: Math.max(0, ...busy) });
            } else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }), name);
      for (const name of names) {
        if (!(await railButton(name).count())) {
          console.log(`  ⚠ no rail item labelled "${name}" at ${new URL(page.url()).pathname} (perf-reports/account-hop-missing.png)`);
          await page.screenshot({ path: resolve(OUT, "account-hop-missing.png") });
        }
      }
      // One untimed round, so both are mounted once as a member would have them.
      for (const name of names) {
        await hop(name);
        await page.waitForTimeout(3000);
      }
      await resetCounters(page);
      await page.evaluate(() => window.__armadaPerf?.renders?.(true));
      const a = await metrics(cdp);
      const t = Date.now();
      const rounds = Number(opt("rounds", "4"));
      const hops = [];
      const { hot } = await cpuProfile("account-hop", async () => {
        for (let r = 0; r < rounds; r++) {
          for (const name of names) {
            const h = await hop(name);
            hops.push(h);
            if (h.shownMs < 0) await page.screenshot({ path: resolve(OUT, "account-hop-stuck.png") });
            await page.waitForTimeout(2500);
          }
        }
      });
      const b = await metrics(cdp);
      for (const h of hops) console.log(`  → ${h.to}: shown ${h.shownMs}ms, long tasks ${h.busyMs}ms (${h.longTasks}, max ${h.maxTaskMs})`);
      save("account-hop", { hops, hot, cost: cost(a, b, (Date.now() - t) / 1000), errors: errorsSince(mark), report: await report(page) });
      // Nothing of this account outlives the scenario on this origin.
      await page.evaluate(() => localStorage.clear());
    }
  }

  if (wants("account-storage")) {
    // What a real account's settings and sync state (KV + localStorage) grows by while
    // it reads: every channel of every rail community, then every DM.
    const who = accountFromEnv();
    if (!who) {
      console.log("\n▶ account-storage skipped: set ARMADA_PERF_NSEC");
    } else {
      console.log(`\n▶ account-storage as ${nip19.npubEncode(who.pubkey).slice(0, 16)}…`);
      const mark = errors.length;
      await signInAndSettle(who);
      await resetCounters(page);
      const before = await storageByPrefix();
      const dwell = Number(opt("dwell", "1500"));
      const visited = { channels: 0, dms: 0 };
      const communities = await page.evaluate(() =>
        [...new Set([...document.querySelectorAll('a[href^="/c/"]')].map((a) => a.getAttribute("href")).filter((h) => /^\/c\/[^/]+$/.test(h)))]);
      for (const path of communities) {
        await softNavigate(page, path);
        await page.waitForTimeout(dwell);
        const channels = await page.evaluate(() => [...new Set([...document.querySelectorAll("[data-channel]")].map((b) => b.getAttribute("data-channel")))]);
        for (const id of channels) {
          await page.evaluate((c) => document.querySelector(`[data-channel="${c}"]`)?.click(), id);
          await page.waitForTimeout(dwell);
          visited.channels++;
        }
      }
      await softNavigate(page, "/dm");
      await page.waitForTimeout(dwell);
      const dms = await page.evaluate(() => [...new Set([...document.querySelectorAll("[data-conversation]")].map((b) => b.getAttribute("data-conversation")))]);
      for (const key of dms) {
        await page.evaluate((c) => document.querySelector(`[data-conversation="${CSS.escape(c)}"]`)?.click(), key);
        await page.waitForTimeout(dwell);
        visited.dms++;
      }
      await page.waitForTimeout(5000);
      const after = await storageByPrefix();
      const rows = [...new Set([...Object.keys(before), ...Object.keys(after)])].map((prefix) => ({
        prefix,
        keys: after[prefix]?.keys ?? 0,
        bytes: after[prefix]?.bytes ?? 0,
        grewKeys: (after[prefix]?.keys ?? 0) - (before[prefix]?.keys ?? 0),
        grewBytes: (after[prefix]?.bytes ?? 0) - (before[prefix]?.bytes ?? 0),
      }));
      const total = (o) => Object.values(o).reduce((n, r) => n + r.bytes, 0);
      console.log(`  visited ${communities.length} communities, ${visited.channels} channels, ${visited.dms} DMs`);
      console.log(`  settings and sync state: ${(total(before) / 1e6).toFixed(2)} MB → ${(total(after) / 1e6).toFixed(2)} MB`);
      for (const r of [...rows].sort((x, y) => y.grewBytes - x.grewBytes).slice(0, 15)) {
        console.log(`  ${(r.grewBytes / 1e3).toFixed(0).padStart(7)} KB (+${r.grewKeys} keys)  now ${(r.bytes / 1e3).toFixed(0)} KB in ${r.keys}  ${r.prefix}`);
      }
      const kvWrites = (await report(page)).boot.aggregates.filter((a) => a.label.startsWith("kv.set")).slice(0, 20)
        .map((a) => `${a.count}× ${a.units ?? "?"} ${a.unitName ?? ""} ${a.label}`);
      save("account-storage", { visited, communities: communities.length, before, after, rows, kvWrites, errors: errorsSince(mark) });
      await page.evaluate(() => localStorage.clear());
    }
  }

  // Seed through the production writers, on the app's own origin.
  await page.goto("/e2e/screenshotSeed.html");
  await login(world.me);
  if (USER_DATA && storeMark()) {
    console.log(`\nopening the stored profile ${USER_DATA} (seeded ${storeMark().seededAt})`);
  } else {
    await page.waitForFunction(() => Boolean(window.__armadaSeed), null, { timeout: 60_000 });
    const seedStart = Date.now();
    await page.evaluate((p) => window.__armadaSeed(p), world.payload);
    console.log(`\nseeded ${world.payload.messages.length} DMs across ${world.peers.length} conversations in ${Date.now() - seedStart}ms`);
    if (USER_DATA) writeFileSync(STORE_MARK, JSON.stringify({ seededAt: new Date().toISOString(), communities: [] }));
  }

  if (wants("boot") || wants("idle-thread") || wants("scroll")) {
    console.log("\n▶ boot (cold load into the big thread)");
    let mark = errors.length;
    const t0 = Date.now();
    await page.goto(`/dm/${big.npub}`);
    const painted = await until(page, bigVisible, 90_000);
    const bootMs = Date.now() - t0;
    await perfReady(page);
    save("boot", { bootMs, painted, errors: errorsSince(mark), report: await report(page) });

    if (wants("idle-thread")) {
      console.log(`▶ idle-thread (${IDLE_SEC}s)`);
      mark = errors.length;
      await page.waitForTimeout(5000);
      const idle = await measureIdle(page, cdp, IDLE_SEC);
      save("idle-thread", { idle, errors: errorsSince(mark), report: await report(page) });
    }

    if (wants("scroll")) {
      console.log("▶ scroll (page the big thread back)");
      mark = errors.length;
      await resetCounters(page);
      const a = await metrics(cdp);
      const t = Date.now();
      const { result: steps, hot } = await cpuProfile("scroll", scrollBack);
      const b = await metrics(cdp);
      const reachedFirst = await page.getByText("(#0)", { exact: false }).count();
      save("scroll", {
        hot,
        scroll: cost(a, b, (Date.now() - t) / 1000),
        renderedRowsPerStep: steps,
        reachedFirstMessage: reachedFirst > 0,
        errors: errorsSince(mark),
        report: await report(page),
      });
    }
  }

  if (wants("switch")) {
    console.log("\n▶ switch (conversation hopping, heap floor per round)");
    const mark = errors.length;
    await page.goto("/dm");
    await until(page, () => page.getByText("peer1", { exact: true }).first().isVisible(), 90_000);
    await perfReady(page);
    await page.waitForTimeout(3000);
    const floors = [await heapFloorMB(cdp)];
    await resetCounters(page);
    const a = await metrics(cdp);
    const t = Date.now();
    const targets = world.peers.slice(0, 15);
    const { hot } = await cpuProfile("switch", async () => {
      for (let round = 0; round < 4; round++) {
        for (const p of targets) {
          await softNavigate(page, `/dm/${p.npub}`);
          await page.waitForTimeout(600);
        }
        floors.push(await heapFloorMB(cdp));
      }
    });
    const b = await metrics(cdp);
    save("switch", {
      hot,
      switches: targets.length * 4,
      cost: cost(a, b, (Date.now() - t) / 1000),
      heapFloorMBPerRound: floors,
      errors: errorsSince(mark),
      report: await report(page),
    });
  }

  const concordScenarios = ["concord-boot", "concord-idle", "concord-scroll", "concord-switch", "concord-open-touch", "concord-type", "concord-type-touch", "actions", "row-anatomy", "leak"];
  if (concordScenarios.some(wants)) {
    // Seed a community: a 3000-message #general and seven small channels.
    await page.goto("/e2e/concordSeed.html");
    await page.waitForFunction(() => Boolean(window.__armadaSeedConcord), null, { timeout: 60_000 });
    const seedAt = Date.now();
    const concord = await page.evaluate(
      (p) => window.__armadaSeedConcord(p),
      {
        sk: Buffer.from(world.me.sk).toString("hex"),
        others: world.peers.slice(0, 8).map((p) => p.pubkey),
        channelSizes: [CONCORD_BIG, 60, 60, 60, 60, 60, 60, 60],
        lines: LINES,
        ranked: process.argv.includes("--ranked"),
      },
    );
    console.log(`\nseeded community ${concord.communityId.slice(0, 8)}… (${CONCORD_BIG} + 7×60 messages) in ${Date.now() - seedAt}ms`);
    const channelPath = (i) => `/c/${concord.communityId}/${concord.channelIds[i]}`;
    const lastGeneral = `${LINES[(CONCORD_BIG - 1) % LINES.length]} (#${CONCORD_BIG - 1})`;
    const generalVisible = () => page.getByText(lastGeneral, { exact: false }).last().isVisible();

    console.log("\n▶ concord-boot (cold load into #general)");
    let mark = errors.length;
    const t0 = Date.now();
    await page.goto(channelPath(0));
    const painted = await until(page, generalVisible, 90_000);
    const bootMs = Date.now() - t0;
    await perfReady(page);
    // Sanity-check a lazily built control still works: the first avatar's
    // profile card must open on its first click.
    const profileCardOpens = await (async () => {
      const avatar = page.locator('[data-scroll-anchor] button[aria-haspopup="dialog"]').last();
      if (!(await avatar.count())) return false;
      await avatar.click({ timeout: 5000 }).catch(() => undefined);
      const opened = await page.locator('[role="dialog"]').first().isVisible({ timeout: 3000 }).catch(() => false);
      await page.keyboard.press("Escape");
      return opened;
    })();
    const coldReport = await report(page);
    // Warm: the same channel reloaded, as every launch after the first opens it, from its snapshot.
    const t1 = Date.now();
    const { result: warmPainted, hot: warmHot } = await cpuProfile("concord-boot-warm", async () => {
      await page.goto(channelPath(0));
      return until(page, generalVisible, 90_000);
    });
    const warmBootMs = Date.now() - t1;
    await perfReady(page);
    // When each script arrived on the warm load: a chunk fetched late holds the first paint behind it.
    const warmScripts = await page.evaluate(() =>
      performance.getEntriesByType("resource")
        .filter((e) => e.name.endsWith(".js"))
        .map((e) => ({ name: e.name.replace(/^.*\/assets\//, ""), start: Math.round(e.startTime), end: Math.round(e.responseEnd), kb: Math.round(e.decodedBodySize / 1024) }))
        .sort((a, b) => a.start - b.start),
    );
    save("concord-boot", { bootMs, painted, warmBootMs, warmPainted, warmHot, warmScripts, profileCardOpens, errors: errorsSince(mark), report: coldReport, warmReport: await report(page) });

    if (wants("concord-idle")) {
      console.log(`▶ concord-idle (${IDLE_SEC}s)`);
      mark = errors.length;
      await page.waitForTimeout(5000);
      const idle = await measureIdle(page, cdp, IDLE_SEC);
      save("concord-idle", { idle, errors: errorsSince(mark), report: await report(page) });
    }

    if (wants("concord-scroll")) {
      console.log("▶ concord-scroll (page #general back)");
      mark = errors.length;
      await resetCounters(page);
      const a = await metrics(cdp);
      const t = Date.now();
      const { result: steps, hot } = await cpuProfile("concord-scroll", scrollBack);
      const b = await metrics(cdp);
      const reachedFirst = await page.getByText("(#0)", { exact: false }).count();
      save("concord-scroll", {
        hot,
        scroll: cost(a, b, (Date.now() - t) / 1000),
        renderedRowsPerStep: steps,
        reachedFirstMessage: reachedFirst > 0,
        listeners: await listenerCensus(),
        errors: errorsSince(mark),
        report: await report(page),
      });
    }

    if (wants("concord-switch")) {
      console.log("▶ concord-switch (channel hopping, heap floor per round)");
      mark = errors.length;
      await page.goto(channelPath(1));
      await until(page, () => page.getByText("(#59)", { exact: false }).first().isVisible(), 90_000);
      await page.waitForTimeout(3000);
      const floors = [await heapFloorMB(cdp)];
      await resetCounters(page);
      const a = await metrics(cdp);
      const t = Date.now();
      const rounds = Number(opt("switch-rounds", "4"));
      const { hot } = await cpuProfile("concord-switch", async () => {
        for (let round = 0; round < rounds; round++) {
          for (let i = 1; i < concord.channelIds.length; i++) {
            await softNavigate(page, channelPath(i));
            await page.waitForTimeout(600);
          }
          floors.push(await heapFloorMB(cdp));
          // With --heap-snapshot: an early and a final snapshot, to diff what the rounds retained.
          if (flag("heap-snapshot") && (round === 1 || round === rounds - 1)) {
            await writeHeapSnapshot(cdp, `concord-switch-r${round}.heapsnapshot`);
          }
        }
      });
      const b = await metrics(cdp);
      save("concord-switch", {
        hot,
        switches: (concord.channelIds.length - 1) * rounds,
        cost: cost(a, b, (Date.now() - t) / 1000),
        heapFloorMBPerRound: floors,
        errors: errorsSince(mark),
        report: await report(page),
      });
    }

    if (wants("concord-open-touch")) {
      console.log("▶ concord-open-touch (tap a channel from the list on a phone)");
      mark = errors.length;
      const opens = await touchOpens(page, cdp, `/c/${concord.communityId}`, ["general", "channel-1", "channel-2", "general", "channel-3", "general"]);
      save("concord-open-touch", { opens, errors: errorsSince(mark) });
    }

    for (const touch of [false, true]) {
      const name = touch ? "concord-type-touch" : "concord-type";
      if (!wants(name)) continue;
      console.log(`▶ ${name} (composing in #general${touch ? ", phone-sized with touch" : ""})`);
      mark = errors.length;
      if (touch) {
        await page.setViewportSize({ width: 412, height: 915 });
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      }
      await page.goto(channelPath(0));
      await until(page, generalVisible, 90_000);
      await page.waitForTimeout(3000);
      const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
      const box = page.locator("main textarea:visible").first();
      await box.click();
      // Keydown → the first task after the next frame: what a keystroke costs
      // the reader, layout included.
      await page.evaluate(() => {
        window.__keyMs = [];
        addEventListener("keydown", (e) => {
          const t0 = e.timeStamp;
          requestAnimationFrame(() => setTimeout(() => window.__keyMs.push(performance.now() - t0)));
        }, true);
      });
      await resetCounters(page);
      const a = await metrics(cdp);
      const t = Date.now();
      let keys = 0;
      /** Whether the long message moved the field onto its own full-width row. */
      let fullWidth = false;
      const { hot } = await cpuProfile(name, async () => {
        for (let round = 0; round < 3; round++) {
          // Long enough to wrap several lines on a phone; edits mid-message
          // take the composer's full re-measure path.
          const text = LINES.slice(0, 6).join(" ");
          await box.pressSequentially(text, { delay: 25 });
          if (round === 0) fullWidth = await box.evaluate((el) => el.parentElement.classList.contains("basis-full"));
          for (let i = 0; i < 40; i++) await page.keyboard.press("Backspace", { delay: 25 });
          await box.pressSequentially(LINES[7], { delay: 25 });
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.press("Backspace");
          keys += text.length + 40 + LINES[7].length + 2;
        }
      });
      const b = await metrics(cdp);
      const ms = (await page.evaluate(() => window.__keyMs)).sort((x, y) => x - y);
      const at = (q) => Math.round(ms[Math.min(ms.length - 1, Math.floor(ms.length * q))] * 10) / 10;
      save(name, {
        hot,
        coarsePointer: coarse,
        fullWidth,
        keys,
        keyToFrameMs: { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) },
        perKey: {
          taskMs: Math.round(((b.TaskDuration - a.TaskDuration) / keys) * 1e4) / 10,
          scriptMs: Math.round(((b.ScriptDuration - a.ScriptDuration) / keys) * 1e4) / 10,
          layoutMs: Math.round(((b.LayoutDuration - a.LayoutDuration) / keys) * 1e4) / 10,
          styleMs: Math.round(((b.RecalcStyleDuration - a.RecalcStyleDuration) / keys) * 1e4) / 10,
          layouts: Math.round(((b.LayoutCount - a.LayoutCount) / keys) * 100) / 100,
        },
        cost: cost(a, b, (Date.now() - t) / 1000),
        errors: errorsSince(mark),
        report: await report(page),
      });
      if (touch) {
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        await page.setViewportSize({ width: 1280, height: 800 });
      }
    }

    if (wants("row-anatomy")) {
      console.log("▶ row-anatomy (a channel's rows against a page with none)");
      mark = errors.length;
      const census = async () => {
        await page.waitForTimeout(2500);
        const floor = await memoryFloor(cdp);
        const sites = flag("listener-sites") ? await listenerSites(cdp) : undefined;
        const rows = await page.evaluate(() => document.querySelectorAll("[data-scroll-anchor]").length);
        return { ...floor, sites, rows };
      };
      await softNavigate(page, "/settings");
      const before = await census();
      // The last of the small channels, which no scenario before this one opened.
      await softNavigate(page, channelPath(concord.channelIds.length - 1));
      const after = await census();
      // Menu roots render nothing of their own; their triggers say where they are.
      const menus = await page.evaluate(() => {
        const where = (el) => (el.closest("[data-scroll-anchor]") ? "message row" : el.closest("aside") ? "aside" : el.closest("header") ? "header" : el.closest("nav") ? "nav" : el.closest("main") ? "main" : "elsewhere");
        const out = {};
        for (const el of document.querySelectorAll('[aria-haspopup="menu"]')) out[where(el)] = (out[where(el)] ?? 0) + 1;
        return out;
      });
      console.log(`  menu triggers on the page: ${JSON.stringify(menus)}`);
      const rows = Math.max(1, after.rows - before.rows);
      const per = (k) => Math.round(((after[k] - before[k]) / rows) * 10) / 10;
      const r = {
        rows: after.rows,
        perRow: { domNodes: per("domNodes"), listeners: per("listeners"), heapKB: Math.round(((after.heapMB - before.heapMB) * 1024) / rows) },
        listenerSites: before.sites && listenerSiteGrowth(before.sites, after.sites).grew.slice(0, 25),
      };
      console.log(`  ${r.rows} rows mounted: per row ${r.perRow.domNodes} DOM nodes, ${r.perRow.listeners} listeners, ~${r.perRow.heapKB} KB heap (the timeline's chrome included)`);
      if (r.listenerSites) for (const line of r.listenerSites) console.log(`    ${line}`);
      save("row-anatomy", { ...r, errors: errorsSince(mark) });
    }

    if (wants("actions")) {
      const reps = Math.max(4, Number(opt("action-reps", "8")));
      console.log(`▶ actions (${reps} repetitions of each: CPU per action, what each leaves behind)`);
      mark = errors.length;
      const box = () => page.locator("main textarea:visible").first();
      // Each action moves between states, so every repetition is the same work.
      const go = (...paths) => paths.map((p) => () => softNavigate(page, p));
      const actions = [
        { name: "channel switch (60-message channels)", steps: go(channelPath(1), channelPath(2)) },
        { name: "channel switch (#general 3000 ↔ 60)", steps: go(channelPath(0), channelPath(1)) },
        { name: "DM switch (small threads)", steps: go(`/dm/${world.peers[1].npub}`, `/dm/${world.peers[2].npub}`) },
        { name: "DM switch (3000-message thread ↔ small)", steps: go(`/dm/${big.npub}`, `/dm/${world.peers[1].npub}`) },
        { name: "community ↔ DM list", steps: go(channelPath(1), "/dm") },
        { name: "profile ↔ channel", steps: go(`/${world.peers[1].npub}`, channelPath(1)) },
        { name: "settings ↔ channel", steps: go("/settings", channelPath(1)) },
        { name: "notifications ↔ channel", steps: go("/notifications", channelPath(1)) },
        {
          name: "send a message (60-message channel)",
          setup: () => softNavigate(page, channelPath(3)),
          steps: [async (i) => {
            await box().click();
            await box().fill(`perf action message ${i}`);
            await page.keyboard.press("Enter");
          }],
        },
        {
          // A settings write nothing on screen reads (`hapticIntensity`), arriving as another
          // tab's: the cost is whatever re-renders for a config change it doesn't use.
          name: "unrelated settings write (#general)",
          setup: () => softNavigate(page, channelPath(0)),
          steps: ["light", "medium"].map((level) => async () => {
            await page.evaluate((level) => {
              // The account's config (`accountScopedKey`), which holds only what has been set.
              const pubkey = localStorage.getItem("armada:active-pubkey");
              const key = pubkey ? `armada:app-config:${pubkey}` : "armada:app-config";
              const next = JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), hapticIntensity: level });
              localStorage.setItem(key, next);
              window.dispatchEvent(new StorageEvent("storage", { key, newValue: next, storageArea: localStorage }));
            }, level);
          }),
        },
        {
          // A settings write no message row reads (`memberListVisible`), over #general's loaded rows.
          name: "toggle member list (#general)",
          setup: () => softNavigate(page, channelPath(0)),
          // The toggle lives in the channel header's "More options" menu.
          steps: [0, 1].map(() => async () => {
            await page.locator("header").getByRole("button", { name: "More options" }).first().click();
            await page.getByRole("menuitem", { name: /^(Hide|Show) members$/ }).click();
          }),
        },
      ];
      /** Until the main thread is quiet: two 250 ms windows under 20 ms busy each, or `maxMs`. */
      const settle = async (maxMs = 6000) => {
        const end = Date.now() + maxMs;
        let quiet = 0;
        let prev = (await metrics(cdp)).TaskDuration;
        while (Date.now() < end && quiet < 2) {
          await page.waitForTimeout(250);
          const now = (await metrics(cdp)).TaskDuration;
          quiet = now - prev < 0.02 ? quiet + 1 : 0;
          prev = now;
        }
      };
      const med = (xs) => {
        const v = [...xs].sort((a, b) => a - b);
        return Math.round(v[Math.floor(v.length / 2)] * 10) / 10;
      };
      const p90 = (xs) => {
        const v = [...xs].sort((a, b) => a - b);
        return Math.round(v[Math.min(v.length - 1, Math.floor(v.length * 0.9))] * 10) / 10;
      };
      const heapFor = opt("action-heap", "");
      const results = [];
      for (const action of actions) {
        const snap = heapFor.split(",").some((t) => t !== "" && action.name.includes(t)) && !flag("no-heap-snapshot");
        const file = (n) => `actions-${action.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${n}.heapsnapshot`;
        await action.setup?.();
        // Every state once first: lazy chunks and first-open caches aren't one repetition's.
        for (const step of action.steps) {
          await step(-1);
          await settle();
          await dismissRestore(page);
        }
        await resetCounters(page);
        if (flag("action-renders")) await page.evaluate(() => window.__armadaPerf?.renders?.(true));
        const floors = [await memoryFloor(cdp)];
        const per = { task: [], script: [], layout: [], style: [], transientKB: [] };
        const slug = action.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
        if (flag("alloc-profile")) {
          await cdp.send("HeapProfiler.enable");
          await cdp.send("HeapProfiler.startSampling", { samplingInterval: 16384 });
        }
        const { hot } = await cpuProfile(`actions-${slug}`, async () => {
        for (let i = 0; i < reps; i++) {
          for (const step of action.steps) {
            const a = await metrics(cdp);
            await step(i);
            await settle();
            const b = await metrics(cdp);
            per.task.push((b.TaskDuration - a.TaskDuration) * 1000);
            per.script.push((b.ScriptDuration - a.ScriptDuration) * 1000);
            per.layout.push((b.LayoutDuration - a.LayoutDuration) * 1000);
            per.style.push((b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000);
            per.transientKB.push((b.JSHeapUsedSize - a.JSHeapUsedSize) / 1024);
          }
          // The profiler's own counters are measurement, not the app (kept while counting renders).
          if (!flag("action-renders")) await resetCounters(page);
          floors.push(await memoryFloor(cdp));
          if (snap && (i === 1 || i === reps - 1)) await writeHeapSnapshot(cdp, file(i === 1 ? "early" : "late"));
        }
        });
        let allocs;
        if (flag("alloc-profile")) {
          const { profile } = await cdp.send("HeapProfiler.stopSampling");
          // Self bytes sampled per function, over every navigation of the action.
          const self = new Map();
          const walk = (node) => {
            const { functionName, url, lineNumber, columnNumber } = node.callFrame;
            const key = `${functionName || "(anonymous)"} (${url.replace(/^.*\/assets\//, "/assets/")}:${lineNumber + 1}:${columnNumber + 1})`;
            self.set(key, (self.get(key) ?? 0) + node.selfSize);
            for (const child of node.children) walk(child);
          };
          walk(profile.head);
          const navs = reps * action.steps.length;
          const total = [...self.values()].reduce((a, b) => a + b, 0);
          allocs = {
            perActionKB: Math.round(total / navs / 1024),
            top: [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, bytes]) => `${Math.round(bytes / navs / 1024)}KB ${resolveSite(k)}`),
          };
        }
        const diff = snap ? runHeapDiff(file("early"), file("late"), file("diff").replace(".heapsnapshot", "")) : undefined;
        if (diff && !diff.error) console.log(`\n  heap diff for ${action.name}:\n${formatDiff(diff).split("\n").slice(0, 40).map((l) => "    " + l).join("\n")}\n`);
        const perAction = (ys) => Math.round((slope(ys) / action.steps.length) * 10) / 10;
        const r = {
          action: action.name,
          cpuMs: { p50: med(per.task), p90: p90(per.task) },
          scriptMs: med(per.script),
          layoutMs: med(per.layout),
          styleMs: med(per.style),
          heapTransientKB: Math.round(med(per.transientKB)),
          retainedKB: perAction(floors.map((f) => f.heapMB * 1024)),
          domNodes: perAction(floors.map((f) => f.domNodes)),
          listeners: perAction(floors.map((f) => f.listeners)),
          heapFloorMB: floors.map((f) => f.heapMB),
          censusGrowth: censusGrowth(floors[0]?.census, floors.at(-1)?.census),
          hot: hot?.map(resolveSite),
          allocs,
          renders: flag("action-renders")
            ? (await report(page)).runtime.react.components.slice(0, Number(opt("render-lines", "15"))).map((c) => `${c.name} ×${((c.renders + c.mounts) / (reps * action.steps.length)).toFixed(1)}/action${c.selfMs ? ` ${(c.selfMs / (reps * action.steps.length)).toFixed(1)}ms` : ""}${c.why ? ` why: ${c.why}` : ""}`)
            : undefined,
        };
        results.push(r);
        console.log(`  ${r.action.padEnd(42)} cpu ${String(r.cpuMs.p50).padStart(7)}ms (p90 ${r.cpuMs.p90}) script ${r.scriptMs} layout ${r.layoutMs} style ${r.styleMs} | retained ${r.retainedKB}KB/action, dom ${r.domNodes}, listeners ${r.listeners}`);
        if (r.hot) for (const line of r.hot.slice(0, Number(opt("hot-lines", "12")))) console.log(`      ${line}`);
        if (r.renders) {
          console.log("      renders per action:");
          for (const line of r.renders) console.log(`        ${line.slice(0, 200)}`);
        }
        if (r.allocs) {
          console.log(`      sampled allocation per action: ~${r.allocs.perActionKB} KB`);
          for (const line of r.allocs.top.slice(0, 10)) console.log(`        ${line}`);
        }
      }
      save("actions", { reps, actions: results, errors: errorsSince(mark), report: await report(page) });
    }

    if (wants("leak")) {
      const rounds = Math.max(3, Number(opt("leak-rounds", "10")));
      console.log(`▶ leak (${rounds} rounds of the same tour, floor per round)`);
      mark = errors.length;
      const tour = [
        `/dm/${big.npub}`,
        ...world.peers.slice(1, 4).map((p) => `/dm/${p.npub}`),
        "/dm",
        ...[0, 1, 2, 3].map(channelPath),
        "/notifications",
        "/settings",
        `/${world.peers[1].npub}`,
      ];
      await page.goto(tour[0]);
      await until(page, bigVisible, 90_000);
      await page.waitForTimeout(3000);
      const floors = [];
      const t = Date.now();
      const a = await metrics(cdp);
      for (let round = 0; round < rounds; round++) {
        for (const path of tour) {
          await softNavigate(page, path);
          await page.waitForTimeout(700);
          await dismissRestore(page);
        }
        // Back to the same place every round, so every floor measures one state.
        await softNavigate(page, tour[0]);
        await page.waitForTimeout(1500);
        // The profiler's own per-window counters are measurement, not the app.
        await resetCounters(page);
        floors.push(await memoryFloor(cdp));
        // Round 1 is still warming (lazy chunks, first-open caches): diff from round 2.
        if (flag("no-heap-snapshot")) continue;
        if (round === 1) await writeHeapSnapshot(cdp, "leak-early.heapsnapshot");
        if (round === rounds - 1) await writeHeapSnapshot(cdp, "leak-late.heapsnapshot");
      }
      const b = await metrics(cdp);
      const warm = floors.slice(1);
      const diff = flag("no-heap-snapshot") ? undefined : runHeapDiff("leak-early.heapsnapshot", "leak-late.heapsnapshot", "leak-diff");
      save("leak", {
        rounds,
        tour: tour.length,
        cost: cost(a, b, (Date.now() - t) / 1000),
        perRound: {
          heapMB: slope(warm.map((f) => f.heapMB)),
          domNodes: slope(warm.map((f) => f.domNodes)),
          listeners: slope(warm.map((f) => f.listeners)),
        },
        heapFloorMB: floors.map((f) => f.heapMB),
        domNodes: floors.map((f) => f.domNodes),
        listeners: floors.map((f) => f.listeners),
        documents: floors.map((f) => f.documents),
        censusGrowth: censusGrowth(floors[1]?.census, floors.at(-1)?.census),
        census: floors.at(-1)?.census,
        heapDiff: diff && {
          error: diff.error,
          heapMB: diff.heapMB,
          detachedNodes: diff.detachedNodes,
          growers: diff.growers?.filter((g) => !g.profiler && !g.devtools).slice(0, 10).map((g) => `+${g.entriesAdded} ${g.owner || "?"} (${g.object})`),
          newByClass: diff.newByClass?.slice(0, 10).map((c) => `${Math.round(c.bytes / 1024)}KB ×${c.count} ${c.class}`),
        },
        errors: errorsSince(mark),
        report: await report(page),
      });
      if (diff && !diff.error) console.log(`\n${formatDiff(diff).split("\n").slice(0, 60).join("\n")}\n(full: perf-reports/leak-diff.txt)`);
    }
  }


  if (wants("concord-live")) {
    // Messages arriving live in an open #general: the main thread each costs with the
    // default window, then again once paging back has grown it to the whole history.
    const LIVE_EACH = Number(opt("live-messages", "30"));
    await installInPageScripts();
    relayBody = "[]";
    await page.goto("/e2e/concordSeed.html");
    await page.evaluate(() => localStorage.setItem("perf-inpage-relay", "1"));
    await page.waitForFunction(() => Boolean(window.__armadaSeedConcordMany), null, { timeout: 60_000 });
    const live = await page.evaluate((p) => window.__armadaSeedConcordMany(p), {
      sk: Buffer.from(world.me.sk).toString("hex"),
      communities: 1,
      members: 40,
      messages: CONCORD_BIG,
      missed: 0,
      later: LIVE_EACH * 2,
      laterInMs: 30_000,
      lines: LINES,
    });
    relayBody = JSON.stringify(live.wraps);
    const [c] = live.communities;
    console.log(`\n▶ concord-live (${LIVE_EACH} arrivals per window size)`);
    const mark = errors.length;
    await page.goto(`/c/${c.communityId}/${c.channelIds[0]}`);
    await perfReady(page);
    await page.waitForTimeout(10_000);
    /** Push each wrap once its date has passed (none: the same windows idle); main-thread ms over a settle. */
    const arrive = async (wraps) => {
      const out = [];
      for (const w of wraps) {
        const due = w ? w.created_at * 1000 + 1000 - Date.now() : 0;
        if (due > 0) await page.waitForTimeout(due);
        const a = await metrics(cdp);
        const t = Date.now();
        if (w) await page.evaluate((e) => window.__armadaRelayPush([e]), w);
        await page.waitForTimeout(1500);
        const b = await metrics(cdp);
        out.push({
          busyMs: Math.round((b.TaskDuration - a.TaskDuration) * 1000),
          scriptMs: Math.round((b.ScriptDuration - a.ScriptDuration) * 1000),
          styleMs: Math.round((b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000),
          layoutMs: Math.round((b.LayoutDuration - a.LayoutDuration) * 1000),
          wallMs: Date.now() - t,
        });
      }
      return out;
    };
    const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
    const summary = (xs) => ({
      medianBusyMs: median(xs.map((x) => x.busyMs)),
      medianScriptMs: median(xs.map((x) => x.scriptMs)),
      medianStyleMs: median(xs.map((x) => x.styleMs)),
      medianLayoutMs: median(xs.map((x) => x.layoutMs)),
      busyMs: xs.map((x) => x.busyMs).join(" "),
    });
    /** The open channel's cached rows, as KB of query data. */
    const channelKB = () => page.evaluate(() => window.__armadaPerf.memory?.()?.queries?.find((q) => q.family === "concord/channel/…")?.dataKB ?? null);
    const toBottom = async () => {
      for (let i = 0; i < 8; i++) {
        await page.evaluate(() => {
          const row = document.querySelector("[data-scroll-anchor]");
          let el = row?.parentElement ?? null;
          while (el && !(el.scrollHeight > el.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
          if (el) el.scrollTop = el.scrollHeight;
        });
        await page.waitForTimeout(750);
      }
    };
    const baseline = await arrive(new Array(LIVE_EACH / 2).fill(null));
    const kbSmall = await channelKB();
    const firstWraps = live.laterWraps.slice(0, LIVE_EACH);
    await resetCounters(page);
    const { result: small } = await cpuProfile("concord-live-small", () => arrive(firstWraps));
    const smallReport = await report(page);
    const shownSmall = await page.getByText(`(#c0-later-${LIVE_EACH - 1})`, { exact: false }).count();
    const steps = await scrollBack();
    await toBottom();
    const kbBig = await channelKB();
    const baselineBig = await arrive(new Array(LIVE_EACH / 2).fill(null));
    // The saved report covers these arrivals only.
    await resetCounters(page);
    const { result: big, hot } = await cpuProfile("concord-live-big", () => arrive(live.laterWraps.slice(LIVE_EACH)));
    const shownBig = await page.getByText(`(#c0-later-${2 * LIVE_EACH - 1})`, { exact: false }).count();
    console.log(`  idle, default window (${kbSmall} KB cached): ${JSON.stringify(summary(baseline))}`);
    console.log(`  arrivals, default window: ${JSON.stringify(summary(small))}`);
    console.log(`  idle, after paging back (${kbBig} KB cached): ${JSON.stringify(summary(baselineBig))}`);
    console.log(`  arrivals, after paging back: ${JSON.stringify(summary(big))}`);
    console.log(`  last arrival shown: ${shownSmall > 0} / ${shownBig > 0}`);
    save("concord-live", { baseline: summary(baseline), small: summary(small), baselineBig: summary(baselineBig), big: summary(big), cachedKB: [kbSmall, kbBig], scrollSteps: steps, shown: [shownSmall > 0, shownBig > 0], hot, errors: errorsSince(mark), smallReport, report: await report(page) });
    await page.evaluate(() => localStorage.removeItem("perf-inpage-relay"));
  }

  if (wants("concord-many") || wants("concord-hop")) {
    // Many joined communities with real Guestbooks: how long a boot takes to paint
    // the open channel, and to subscribe every community's chat on the wire.
    const MANY = Number(opt("communities", "20"));
    const MEMBERS = Number(opt("members", "400"));
    const WINDOW_SEC = Number(opt("window-sec", "45"));
    const MISSED = Number(opt("missed", "30"));
    const LATER = Number(opt("later", "10"));
    await installInPageScripts();
    // The `.invalid` relay answers inside the page here (see installInPageRelay): through
    // the routed socket every frame is a CDP round trip, and a few thousand Guestbook
    // wraps back up everything behind them, the app's catch-up included, by seconds.
    relayBody = "[]";
    await page.goto("/e2e/concordSeed.html");
    await page.evaluate(() => localStorage.setItem("perf-inpage-relay", "1"));
    await page.waitForFunction(() => Boolean(window.__armadaSeedConcordMany), null, { timeout: 60_000 });
    const seedAt = Date.now();
    const many = await page.evaluate((p) => window.__armadaSeedConcordMany(p), {
      sk: Buffer.from(world.me.sk).toString("hex"),
      communities: MANY,
      members: MEMBERS,
      messages: 200,
      missed: MISSED,
      later: LATER,
      awaySecs: 7200,
      lines: LINES,
    });
    relayBody = JSON.stringify(many.wraps);
    console.log(`\nseeded ${MANY} communities × ${MEMBERS} members (${many.wraps.length} wraps on the relay) in ${Date.now() - seedAt}ms`);
    const first = many.communities[0];

    const bootOnce = async (label, newestMissed) => {
      console.log(`▶ concord-many ${label}`);
      const mark = errors.length;
      const t0 = Date.now();
      // Watched from the new document's start (installWatch), on the boot timeline's clock.
      await page.evaluate((needles) => localStorage.setItem("perf-watch", JSON.stringify(needles)), { paint: "(#c0-", missed: newestMissed ?? "" });
      await page.goto(`/c/${first.communityId}/${first.channelIds[0]}`, { waitUntil: "commit" });
      const painted = await page.waitForFunction(() => window.__armadaSeen?.paint !== undefined, null, { timeout: 90_000 }).then(() => true, () => false);
      // What storage had done by first paint: whatever the first rows queued behind.
      const atPaint = painted
        ? await page.evaluate(() => {
            const r = JSON.parse(window.__armadaPerf?.json?.() ?? "null");
            return r?.boot.aggregates.slice(0, 80).map((a) => `${Math.round(a.total)}ms ×${a.count}${a.units !== undefined ? ` ${a.units} ${a.unitName}` : ""} ${a.label}`);
          }).catch(() => undefined)
        : undefined;
      await perfReady(page);
      await page.evaluate(() => {
        window.__busy = [];
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.__busy.push([Math.round(e.startTime), Math.round(e.duration)]);
        }).observe({ type: "longtask", buffered: true });
      });
      const wait = WINDOW_SEC * 1000 - (Date.now() - t0);
      if (wait > 0) await page.waitForTimeout(wait);
      const sent = await page.evaluate(() => window.__armadaReqLog ?? []);
      /** Per community, ms since page load until a live REQ named its chat streams; null when none did. */
      const chatSubSent = many.communities.map((c) => {
        const hit = sent.find((r) => r.live && c.chatPks.some((pk) => r.authors.includes(pk)));
        return hit ? hit.t : null;
      });
      const summarize = (xs) => {
        const got = xs.filter((x) => x !== null).sort((a, b) => a - b);
        return { covered: `${got.length}/${xs.length}`, firstMs: got[0] ?? null, medianMs: got[Math.floor(got.length / 2)] ?? null, lastMs: got.at(-1) ?? null };
      };
      const busy = await page.evaluate(() => window.__busy);
      const seen = await page.evaluate(() => window.__armadaSeen ?? {});
      const paintMs = seen.paint ?? null;
      const missedShownMs = seen.missed ?? null;
      const missedLostMs = seen.missedLost ?? null;
      const rep = await report(page);
      const wireQuery = (rep.runtime.queries ?? []).filter((q) => /concord-channels|notif-subs/.test(q.family));
      return {
        painted,
        paintMs,
        missedShownMs,
        missedLostMs,
        chatSubSent: summarize(chatSubSent),
        reqs1059: sent.length,
        longTasks: {
          count: busy.length,
          totalMs: busy.reduce((a, [, d]) => a + d, 0),
          maxMs: Math.max(0, ...busy.map(([, d]) => d)),
          // [start, duration] since page load, on the timeline's clock.
          at: busy.map(([t, d]) => `${t}+${d}`).join(" "),
        },
        wireQueries: wireQuery.map((q) => `${q.fetches} fetch / ${q.updates} update: ${q.family}`),
        topStorage: rep.boot.aggregates.slice(0, 8).map((a) => `${Math.round(a.total)}ms ×${a.count} ${a.label}`),
        atPaint,
        // Every storage operation and read shape, for attributing where the time went.
        aggregates: rep.boot.aggregates.slice(0, 400).map((a) => `${Math.round(a.total)}ms ×${a.count}${a.units !== undefined ? ` ${a.units} ${a.unitName}` : ""} ${a.label}`),
        // Milestones and live kind-1059 REQs, both since page load.
        timeline: rep.boot.timeline.map((m) => `${Math.round(m.at)} ${m.label}${m.detail ? ` (${m.detail})` : ""}`),
        liveReqsSent: sent.filter((r) => r.live).slice(0, 12).map((r) => `${r.t} ${r.authors.length} author(s) since ${r.since}`),
        errors: errorsSince(mark),
      };
    };
    /** What each community's #general stored beyond `base` rows by the window's end, against `want`. */
    const storedBeyond = async (base, want) => {
      await page.goto("/e2e/concordSeed.html");
      await page.waitForFunction(() => Boolean(window.__armadaConcordCoverage), null, { timeout: 60_000 });
      const stored = [];
      for (const c of many.communities) {
        const [general] = await page.evaluate(([id, ch]) => window.__armadaConcordCoverage(id, [ch]), [c.communityId, c.channelIds[0]]);
        stored.push(Math.max(0, general.stored - base));
      }
      return { complete: `${stored.filter((n) => n >= want).length}/${stored.length}`, perCommunity: stored.join(" ") };
    };
    // Cold: two hours away, then the first boot.
    const cold = await bootOnce("cold (first boot after seeding)", MISSED > 0 ? `(#c0-missed-${MISSED - 1})` : undefined);
    if (MISSED > 0) cold.missedStored = await storedBeyond(200, MISSED);
    // Warm: the `later` messages arrive while the app is closed, then a reload.
    // Not before their date: a wrap from the future is held, not caught up on.
    const untilLater = many.laterAtMs + 2_000 - Date.now();
    if (untilLater > 0) await page.waitForTimeout(untilLater);
    relayBody = JSON.stringify([...many.wraps, ...many.laterWraps]);
    const warm = await bootOnce("warm (reload)", LATER > 0 ? `(#c0-later-${LATER - 1})` : undefined);
    if (LATER > 0) warm.missedStored = await storedBeyond(200 + MISSED, LATER);
    if (wants("concord-hop")) {
      // Hopping between the joined communities, each already on disk: how long until the
      // new community's #general shows its rows, and how long the main thread stays busy.
      const HOPS = Number(opt("hops", "8"));
      const ring = many.communities.slice(0, Math.min(4, many.communities.length));
      console.log(`▶ concord-hop (${HOPS} hops over ${ring.length} communities)`);
      await page.goto(`/c/${ring[0].communityId}/${ring[0].channelIds[0]}`);
      await perfReady(page);
      await page.waitForTimeout(10_000);
      const hopMark = errors.length;
      await resetCounters(page);
      const a = await metrics(cdp);
      const t = Date.now();
      const hops = [];
      // One floor per lap of the ring: a leak across hops is a rising floor.
      const floors = [await memoryFloor(cdp)];
      const { hot } = await cpuProfile("concord-hop", async () => {
        for (let i = 1; i <= HOPS; i++) {
          const ci = i % ring.length;
          const c = ring[ci];
          const index = many.communities.indexOf(c);
          hops.push(await page.evaluate(
            ([path, needle]) =>
              new Promise((done) => {
                const busy = [];
                const obs = new PerformanceObserver((list) => {
                  for (const e of list.getEntries()) busy.push(Math.round(e.duration));
                });
                obs.observe({ type: "longtask" });
                const start = performance.now();
                history.pushState({}, "", path);
                dispatchEvent(new PopStateEvent("popstate"));
                let shown = -1;
                let lastBusyEnd = start;
                const check = () => {
                  const now = performance.now();
                  if (shown < 0 && document.querySelector("main")?.textContent?.includes(needle)) shown = Math.round(now - start);
                  // Settled: the rows are up and no frame took longer than 50ms for a second.
                  if (now - lastBusyEnd > 50) lastBusyEnd = now;
                  if ((shown >= 0 && now - start > 1000 + shown) || now - start > 15_000) {
                    obs.disconnect();
                    done({ shownMs: shown, busyMs: busy.reduce((x, y) => x + y, 0), longTasks: busy.length, maxTaskMs: Math.max(0, ...busy) });
                  } else requestAnimationFrame(check);
                };
                requestAnimationFrame(check);
              }),
            [`/c/${c.communityId}/${c.channelIds[0]}`, `(#c${index}-`],
          ));
          await page.waitForTimeout(2000);
          if (i % ring.length === 0) {
            floors.push(await memoryFloor(cdp));
            // With --heap-snapshot: the second lap against the last, to diff what the hops retained.
            const lap = i / ring.length;
            if (flag("heap-snapshot") && lap === 2) await writeHeapSnapshot(cdp, "concord-hop-early.heapsnapshot");
            if (flag("heap-snapshot") && i + ring.length > HOPS) await writeHeapSnapshot(cdp, "concord-hop-late.heapsnapshot");
          }
        }
      });
      const b = await metrics(cdp);
      const shown = hops.map((h) => h.shownMs);
      console.log(`  shown ms: ${shown.join(" ")}; long-task ms per hop: ${hops.map((h) => h.busyMs).join(" ")}`);
      const growth = {
        heapMBPerLap: slope(floors.map((f) => f.heapMB)),
        domNodesPerLap: slope(floors.map((f) => f.domNodes)),
        listenersPerLap: slope(floors.map((f) => f.listeners)),
        census: censusGrowth(floors[0].census, floors.at(-1).census),
      };
      console.log(`  floor per lap: heap ${floors.map((f) => f.heapMB).join(" ")} MB; DOM ${floors.map((f) => f.domNodes).join(" ")}; listeners ${floors.map((f) => f.listeners).join(" ")}`);
      console.log(`  growth: ${JSON.stringify(growth, null, 2)}`);
      const heapDiff = flag("heap-snapshot") ? runHeapDiff("concord-hop-early.heapsnapshot", "concord-hop-late.heapsnapshot", "concord-hop-diff") : undefined;
      save("concord-hop", { hops, floors: floors.map(({ census, ...f }) => f), growth, heapDiff: heapDiff?.error ? heapDiff : undefined, hot, cost: cost(a, b, (Date.now() - t) / 1000), errors: errorsSince(hopMark), report: await report(page) });
    }
    const span = (ws) => (ws.length ? `${Math.min(...ws.map((w) => w.created_at))}..${Math.max(...ws.map((w) => w.created_at))}` : "none");
    const relaySpans = { later: span(many.laterWraps), planes: span(many.wraps.filter((w) => !many.communities.some((c) => c.chatPks.includes(w.pubkey)))) };
    save("concord-many", { communities: MANY, members: MEMBERS, windowSec: WINDOW_SEC, relaySpans, cold, warm });
    await page.evaluate(() => {
      localStorage.removeItem("perf-inpage-relay");
      localStorage.removeItem("perf-watch");
    });
  }

  if (wants("dm-many")) {
    // The seeded account (40 conversations) back after 30 minutes away: 20 DMs wait on
    // its DM relay. A cold boot into the DM list, then 10 more arrive while the app is
    // closed and a warm reload opens the thread they're in.
    await installInPageScripts();
    const MISSED_DMS = 20;
    const LATER_DMS = 10;
    const senders = world.peers.slice(1, 11);
    const wrapDm = (from, i, label, createdAt) => {
      const rumor = { kind: 14, content: `${LINES[i % LINES.length]} (dm-${label}-${i})`, tags: [["p", world.me.pubkey]], created_at: createdAt, pubkey: from.pubkey };
      rumor.id = getEventHash(rumor);
      const seal = finalizeEvent(
        { kind: 13, content: nip44.encrypt(JSON.stringify(rumor), nip44.getConversationKey(from.sk, world.me.pubkey)), tags: [], created_at: createdAt },
        from.sk,
      );
      const wrapSk = generateSecretKey();
      return finalizeEvent(
        { kind: 1059, content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(wrapSk, world.me.pubkey)), tags: [["p", world.me.pubkey]], created_at: createdAt },
        wrapSk,
      );
    };
    const start = Math.floor(Date.now() / 1000);
    const missed = Array.from({ length: MISSED_DMS }, (_, i) => wrapDm(senders[i % senders.length], i, "missed", start - 1800 + i * 60));
    const lastSender = senders[(MISSED_DMS - 1) % senders.length];

    await page.goto("/e2e/screenshotSeed.html");
    await login(world.me);
    await page.evaluate((pk) => {
      const key = `armada:app-config:${pk}`;
      const cur = JSON.parse(localStorage.getItem(key) ?? "{}");
      // One of them slow: what a DM shows behind is the point. It is one of the account's own
      // relays too, so the self-state reads (the contact list, which this account lacks) wait on it.
      const relays = [...(cur.relayMetadata?.relays ?? []), { url: "wss://slow.invalid", read: true, write: true }];
      localStorage.setItem(key, JSON.stringify({
        ...cur,
        dmRelays: ["wss://dm.invalid", "wss://slow.invalid"],
        relayMetadata: { relays, updatedAt: Math.floor(Date.now() / 1000), pubkey: pk },
      }));
      localStorage.setItem("perf-inpage-relay", "1");
    }, world.me.pubkey);
    relayBody = JSON.stringify(missed);

    const bootDm = async (label, path, needles) => {
      console.log(`▶ dm-many ${label}`);
      const mark = errors.length;
      const t0 = Date.now();
      await page.evaluate((n) => localStorage.setItem("perf-watch", JSON.stringify({ ...n, root: "body" })), needles);
      await page.goto(path, { waitUntil: "commit" });
      const painted = await page.waitForFunction(() => window.__armadaSeen?.paint !== undefined, null, { timeout: 90_000 }).then(() => true, () => false);
      await perfReady(page);
      const wait = Number(opt("window-sec", "30")) * 1000 - (Date.now() - t0);
      if (wait > 0) await page.waitForTimeout(wait);
      const seen = await page.evaluate(() => window.__armadaSeen ?? {});
      const rep = await report(page);
      return {
        painted,
        paintMs: seen.paint ?? null,
        missedShownMs: seen.missed ?? null,
        missedLostMs: seen.missedLost ?? null,
        timeline: rep.boot.timeline.map((m) => `${Math.round(m.at)} ${m.label}${m.detail ? ` (${m.detail})` : ""}`),
        topStorage: rep.boot.aggregates.slice(0, 8).map((a) => `${Math.round(a.total)}ms ×${a.count} ${a.label}`),
        aggregates: rep.boot.aggregates.slice(0, 400).map((a) => `${Math.round(a.total)}ms ×${a.count}${a.units !== undefined ? ` ${a.units} ${a.unitName}` : ""} ${a.label}`),
        errors: errorsSince(mark),
      };
    };
    // The list paints a conversation's name; the newest missed DM is its preview.
    const cold = await bootDm("cold (DM list)", "/dm", { paint: "peer3", missed: `(dm-missed-${MISSED_DMS - 1})` });
    const later = Array.from({ length: LATER_DMS }, (_, i) => wrapDm(lastSender, i, "later", Math.floor(Date.now() / 1000) - LATER_DMS + i));
    relayBody = JSON.stringify([...missed, ...later]);
    const warm = await bootDm("warm (the thread)", `/dm/${lastSender.npub}`, { paint: `(dm-missed-${MISSED_DMS - 1})`, missed: `(dm-later-${LATER_DMS - 1})` });
    save("dm-many", { cold, warm });
    await page.evaluate(() => {
      localStorage.removeItem("perf-inpage-relay");
      localStorage.removeItem("perf-watch");
    });
  }

  if (wants("routes")) {
    // Pages with no message timeline: how long the boot gate holds the wire on each.
    console.log("\n▶ routes (when the wire starts on pages with no timeline)");
    const mark = errors.length;
    const out = {};
    for (const path of ["/notifications", "/settings", "/discover", "/invites", `/${world.peers[1].npub}`]) {
      await page.goto(path);
      await perfReady(page);
      await page.waitForTimeout(7_000);
      const rep = await report(page);
      const at = (label) => rep.boot.timeline.find((m) => m.label === label)?.at;
      out[path.startsWith("/npub") ? "/<profile>" : path] = { wireMount: at("wire.mount") === undefined ? null : Math.round(at("wire.mount")) };
    }
    save("routes", { routes: out, errors: errorsSince(mark) });
  }

  if (wants("concord-walk")) {
    // A community as a fresh device holds it: the newest page of each channel
    // on disk, the whole history on its relay. #general is open and nothing is
    // touched while the background walk reads the rest.
    const WALK_SIZES = [3000, 600, 600, 600, 600, 600, 600, 600];
    const WALK_SEC = Number(opt("walk-sec", "90"));
    await page.goto("/e2e/concordSeed.html");
    await page.waitForFunction(() => Boolean(window.__armadaSeedConcord), null, { timeout: 60_000 });
    const seedAt = Date.now();
    const walk = await page.evaluate(
      (p) => window.__armadaSeedConcord(p),
      {
        sk: Buffer.from(world.me.sk).toString("hex"),
        others: [],
        channelSizes: WALK_SIZES,
        lines: LINES,
        relayHistory: { localNewest: 50 },
      },
    );
    fakeRelayEvents = walk.wraps;
    console.log(`\nseeded walk community: ${walk.wraps.length} wraps on the relay, 50/channel on disk, in ${Date.now() - seedAt}ms`);

    console.log(`▶ concord-walk (${WALK_SEC}s with #general open)`);
    const mark = errors.length;
    const lastWalk = `${LINES[(WALK_SIZES[0] - 1) % LINES.length]} (#${WALK_SIZES[0] - 1})`;
    await page.goto(`/c/${walk.communityId}/${walk.channelIds[0]}`);
    await until(page, () => page.getByText(lastWalk, { exact: false }).last().isVisible(), 90_000);
    await perfReady(page);
    fakeRelayReqs.reqs = 0;
    fakeRelayReqs.events = 0;
    // Per-second main-thread busy share, to see the walk's shape, not just its mean.
    await page.evaluate(() => {
      window.__busy = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__busy.push([Math.round(e.startTime), Math.round(e.duration)]);
      }).observe({ type: "longtask", buffered: false });
    });
    // With --heap-snapshot: the heap before the walk, to diff against after it.
    const heapFloorBeforeMB = await heapFloorMB(cdp);
    if (flag("heap-snapshot")) await writeHeapSnapshot(cdp, "concord-walk-before.heapsnapshot");
    await resetCounters(page);
    const a = await metrics(cdp);
    const t = Date.now();
    const { hot } = await cpuProfile("concord-walk", () => page.waitForTimeout(WALK_SEC * 1000));
    const b = await metrics(cdp);
    const longTasks = await page.evaluate(() => window.__busy);
    const rep = await report(page);
    const relay = { ...fakeRelayReqs };
    // The same page once the walk has had its window: what it costs to sit there afterwards.
    const after = await measureIdle(page, cdp, Number(opt("walk-after-sec", "60")));
    const heapFloorAfterMB = await heapFloorMB(cdp);
    // Read after that forced GC: `after.listeners` still counts collectable abort and request listeners.
    const listenersAfterGc = (await metrics(cdp)).JSEventListeners;
    // What the walk left retained, for DevTools → Memory → load.
    if (flag("heap-snapshot")) {
      await writeHeapSnapshot(cdp, "concord-walk.heapsnapshot");
      const diff = runHeapDiff("concord-walk-before.heapsnapshot", "concord-walk.heapsnapshot", "concord-walk-diff");
      if (diff && !diff.error) console.log(`\n${formatDiff(diff).split("\n").slice(0, 80).join("\n")}\n(full: perf-reports/concord-walk-diff.txt)`);
      else if (diff?.error) console.log(`heap diff failed: ${diff.error}`);
    }
    // Read the coverage from the seed page, which bundles the store's readers.
    await page.goto("/e2e/concordSeed.html");
    await page.waitForFunction(() => Boolean(window.__armadaConcordCoverage), null, { timeout: 60_000 });
    const coverage = await page.evaluate(([c, ids]) => window.__armadaConcordCoverage(c, ids), [walk.communityId, walk.channelIds]);
    const stored = coverage.reduce((n, c) => n + c.stored, 0);
    save("concord-walk", {
      hot,
      cost: cost(a, b, (Date.now() - t) / 1000),
      after,
      heapFloorBeforeMB,
      heapFloorAfterMB,
      listenersAfterGc,
      longTasks: {
        count: longTasks.length,
        totalMs: longTasks.reduce((n, [, d]) => n + d, 0),
        maxMs: longTasks.reduce((n, [, d]) => Math.max(n, d), 0),
        over100ms: longTasks.filter(([, d]) => d > 100).length,
      },
      relay,
      walked: { stored, of: walk.wraps.length, channelsExhausted: coverage.filter((c) => c.exhausted).length, perChannel: coverage },
      errors: errorsSince(mark),
      report: rep,
    });
    fakeRelayEvents = [];
  }


  if (wants("dm-walk")) {
    // NIP-17 the way a fresh login meets it: every message a real gift wrap on
    // the account's DM relay, nothing on disk.
    const dmMe = person("dm-walk-me");
    const senders = Array.from({ length: 20 }, (_, i) => person(`dm-peer${i}`));
    const DM_WALK = 3000;
    const WALK_SEC = Number(opt("walk-sec", "90"));
    const span = 86400 * 90;
    const wraps = [];
    const builtAt = Date.now();
    for (let i = 0; i < DM_WALK; i++) {
      const from = senders[i % senders.length];
      const createdAt = nowSec - span + Math.floor((span * i) / DM_WALK);
      const rumor = { kind: 14, content: `${LINES[i % LINES.length]} (#${i})`, tags: [["p", dmMe.pubkey]], created_at: createdAt, pubkey: from.pubkey };
      rumor.id = getEventHash(rumor);
      const seal = finalizeEvent(
        { kind: 13, content: nip44.encrypt(JSON.stringify(rumor), nip44.getConversationKey(from.sk, dmMe.pubkey)), tags: [], created_at: createdAt },
        from.sk,
      );
      const wrapSk = generateSecretKey();
      wraps.push(finalizeEvent(
        { kind: 1059, content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(wrapSk, dmMe.pubkey)), tags: [["p", dmMe.pubkey]], created_at: createdAt },
        wrapSk,
      ));
    }
    console.log(`\nbuilt ${DM_WALK} gift wraps in ${Date.now() - builtAt}ms`);

    await page.goto("/e2e/screenshotSeed.html");
    await login(dmMe);
    await page.evaluate((pk) => {
      localStorage.setItem(`armada:app-config:${pk}`, JSON.stringify({ dmRelays: ["wss://dm.invalid"], useAppRelays: false }));
    }, dmMe.pubkey);
    fakeRelayEvents = wraps;

    console.log(`▶ dm-walk (${WALK_SEC}s with the DM list open)`);
    const mark = errors.length;
    fakeRelayReqs.reqs = 0;
    fakeRelayReqs.events = 0;
    await page.goto("/dm");
    await perfReady(page);
    await page.evaluate(() => {
      window.__busy = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__busy.push([Math.round(e.startTime), Math.round(e.duration)]);
      }).observe({ type: "longtask", buffered: false });
    });
    await resetCounters(page);
    const a = await metrics(cdp);
    const t = Date.now();
    const { hot } = await cpuProfile("dm-walk", () => page.waitForTimeout(WALK_SEC * 1000));
    const b = await metrics(cdp);
    const longTasks = await page.evaluate(() => window.__busy);
    const rep = await report(page);
    const relay = { ...fakeRelayReqs };
    const after = await measureIdle(page, cdp, Number(opt("walk-after-sec", "60")));
    const heapFloorAfterMB = await heapFloorMB(cdp);
    await page.goto("/e2e/screenshotSeed.html");
    await page.waitForFunction(() => Boolean(window.__armadaDmCoverage), null, { timeout: 60_000 });
    const coverage = await page.evaluate((pk) => window.__armadaDmCoverage(pk), dmMe.pubkey);
    save("dm-walk", {
      hot,
      cost: cost(a, b, (Date.now() - t) / 1000),
      after,
      heapFloorAfterMB,
      longTasks: {
        count: longTasks.length,
        totalMs: longTasks.reduce((n, [, d]) => n + d, 0),
        maxMs: longTasks.reduce((n, [, d]) => Math.max(n, d), 0),
        over100ms: longTasks.filter(([, d]) => d > 100).length,
      },
      relay,
      walked: { stored: coverage.stored, of: DM_WALK, relaysExhausted: coverage.exhausted.length },
      errors: errorsSince(mark),
      report: rep,
    });
    fakeRelayEvents = [];
    // Back to the world's account for whatever runs next.
    await login(world.me);
  }

  if (LIVE.filter((n) => !n.startsWith("store-")).some(wants)) {
    if (!INVITE) {
      console.log("\n▶ live-switch skipped: pass --invite <url>");
    } else {
      console.log("\n▶ live-switch (join a real community, then switch in and out of it)");
      const mark = errors.length;
      // `--trace`: the app's sync trace for the whole run (`localStorage.debugSync`), ms since
      // the first join, in `live-trace.log`. Off by default: the logging costs main-thread time.
      const liveT0 = Date.now();
      const traceLines = [];
      if (flag("trace")) {
        page.on("console", (m) => {
          const text = m.text();
          if (text.includes("[sync")) traceLines.push(`${Date.now() - liveT0} ${text.replace(/%c/g, "").replace(/color:\S+/g, "")}`);
        });
      }
      const join = async (url) => {
        if (flag("trace")) await page.evaluate(() => localStorage.setItem("debugSync", "1")).catch(() => undefined);
        const invite = new URL(url);
        await page.goto(invite.pathname + invite.hash);
        const accept = page.getByRole("button", { name: /accept invite/i });
        if (!(await until(page, () => accept.isVisible(), 90_000))) throw new Error(`no Accept for ${invite.pathname}`);
        await accept.click();
        if (!(await until(page, async () => /^\/c\/[^/]+/.test(new URL(page.url()).pathname), 90_000))) throw new Error("join never landed");
        return new URL(page.url()).pathname.match(/^\/c\/[^/]+/)[0];
      };
      const communityPath = await join(INVITE);
      // `--more-invites <file>`: further communities to join (one invite per line), so the
      // measured one shares the app with others catching up, as on a real account.
      const more = opt("more-invites", "");
      if (more) {
        let joined = 0;
        for (const url of readFileSync(more, "utf8").split("\n").map((l) => l.trim()).filter(Boolean)) {
          try {
            await join(url);
            joined++;
          } catch (e) {
            console.log(`  skipped an invite: ${e.message}`);
          }
        }
        console.log(`  joined ${joined} more communities`);
        // Settle in the measured community, so its channel is on disk as a regular's is.
        await page.goto(communityPath);
      }
      // Let the join's sweeps settle: this is the community as a member has
      // it on disk, which is what switching back into it reads.
      const settleSec = Number(opt("settle", "45"));
      console.log(`  joined ${communityPath.slice(0, 14)}…, settling ${settleSec}s`);
      await page.waitForTimeout(settleSec * 1000);
      if (flag("offline")) {
        console.log("  answering every REQ locally from here on (--offline)");
        answerLocally = true;
      }
      // Out to the DM list, not to another community, so the numbers are the
      // community's own mount and unmount.
      const away = "/dm";
      await softNavigate(page, away);
      await page.waitForTimeout(3000);
      const floors = [await heapFloorMB(cdp)];
      await resetCounters(page);
      const a = await metrics(cdp);
      const t = Date.now();
      const rounds = Number(opt("rounds", "6"));
      /** Time from the navigation to the first frame after it with a message row rendered. */
      const switchInMs = [];
      let switchAt0 = 0;
      const { hot } = await cpuProfile("live-switch", async () => {
        for (let round = 0; round < rounds; round++) {
          if (round === 0) switchAt0 = Date.now();
          const ms = await page.evaluate(
            (path) =>
              new Promise((done) => {
                const start = performance.now();
                history.pushState({}, "", path);
                dispatchEvent(new PopStateEvent("popstate"));
                // Each frame's state as it changes, ms after the navigation.
                const states = [];
                let last = "";
                const check = () => {
                  const title = document.querySelector("main header h1")?.textContent ?? "-";
                  const main = document.querySelector("main");
                  const body = (main?.textContent ?? "").replace(main?.querySelector("header")?.textContent ?? "", "").replace(/\s+/g, " ");
                  const s = `${title}|skel=${document.querySelectorAll("main .animate-pulse").length}|rows=${document.querySelectorAll("main [data-scroll-anchor]").length}|text=${body.slice(0, 160)}`;
                  if (s !== last) states.push(`${Math.round(performance.now() - start)} ${s}`);
                  last = s;
                  if (document.querySelector("main [data-scroll-anchor]")) done({ ms: Math.round(performance.now() - start), states });
                  else if (performance.now() - start > 15_000) done({ ms: -1, states });
                  else requestAnimationFrame(check);
                };
                requestAnimationFrame(check);
              }),
            communityPath,
          );
          switchInMs.push(ms.ms);
          console.log(`  switch-in ${round}: ${ms.states.join("  →  ")}`);
          if (round === 0 && flag("trace")) {
            traceLines.push(`${switchAt0 - liveT0} ==== switch-in 0 starts`);
            writeFileSync(resolve(OUT, "live-trace.log"), traceLines.join("\n"));
          }
          await page.waitForTimeout(3000);
          await softNavigate(page, away);
          await page.waitForTimeout(1500);
          floors.push(await heapFloorMB(cdp));
        }
      });
      const b = await metrics(cdp);
      save("live-switch", {
        hot,
        rounds,
        switchInMs,
        cost: cost(a, b, (Date.now() - t) / 1000),
        heapFloorMBPerRound: floors,
        errors: errorsSince(mark),
        report: await report(page),
      });

      if (wants("live-boot")) {
        // A cold start straight into the joined community, as reopening the
        // app is: everything since the page load, for --boot-sec seconds.
        const bootSec = Number(opt("boot-sec", "60"));
        console.log(`▶ live-boot (reload into the community, ${bootSec}s)`);
        const bootMark = errors.length;
        const a2 = await metrics(cdp);
        const t2 = Date.now();
        reqLog.phase = "boot";
        const { hot: bootHot } = await cpuProfile("live-boot", async () => {
          await page.goto(communityPath);
          await perfReady(page);
          await page.waitForTimeout(bootSec * 1000);
        });
        const b2 = await metrics(cdp);
        // CDP's counters restart with the new document, so the reload's cost
        // is everything the fresh document has counted.
        const zero = Object.fromEntries(Object.keys(b2).map((k) => [k, 0]));
        save("live-boot", {
          hot: bootHot,
          cost: cost(b2.TaskDuration < a2.TaskDuration ? zero : a2, b2, (Date.now() - t2) / 1000),
          errors: errorsSince(bootMark),
          ...(flag("req-log") ? { reqLog: { before: reqLogRows("start"), boot: reqLogRows("boot") } } : {}),
          report: await report(page),
        });
        if (flag("req-log")) {
          console.log("  boot REQs by shape (again = received before the reload, dup = twice in the boot):");
          for (const r of reqLogRows("boot").slice(0, 12)) {
            console.log(`    ${r.KB} KB (${r.againKB} KB again) ${r.reqs} REQ ${r.events} ev, ${r.again} again ${r.dup} dup  ${r.shape}  authors ${JSON.stringify(r.topAuthors.slice(0, 3))}`);
          }
        }
      }

      if (wants("live-open-touch")) {
        // The video's path on a phone: launch into the community's channel list, tap a
        // channel, Back, tap another. `--open-wait <s>` is how long the list sits first.
        console.log("▶ live-open-touch (cold launch into the channel list, then tap channels)");
        const openMark = errors.length;
        const names = opt("open-channels", "general,announcements,armada,general").split(",");
        const { result: opens, hot: openHot } = await cpuProfile("live-open-touch", () =>
          touchOpens(page, cdp, communityPath, names, { firstWaitMs: Number(opt("open-wait", "8")) * 1000 }),
        );
        save("live-open-touch", { opens, hot: openHot, errors: errorsSince(openMark), report: await report(page) });
      }

      if (wants("live-idle")) {
        // The joined community open and nobody touching anything: what it
        // costs to leave the app sitting in a busy room.
        console.log(`▶ live-idle (${IDLE_SEC}s)`);
        const idleMark = errors.length;
        // live-switch ends on `away`.
        if (!new URL(page.url()).pathname.startsWith(communityPath)) {
          await softNavigate(page, communityPath);
          await page.waitForTimeout(10_000);
        }
        await resetCounters(page);
        let idle;
        const { hot: idleHot } = await cpuProfile("live-idle", async () => {
          idle = await measureIdle(page, cdp, IDLE_SEC);
        });
        save("live-idle", { hot: idleHot, idle, errors: errorsSince(idleMark), report: await report(page) });
      }

      if (wants("live-export")) {
        // The history export (verify & export, all of it, images embedded, downloaded),
        // and whether the app is as fast after it: the same measurements before, after,
        // and after a reload, since the export writes the whole history to the store.
        console.log("▶ live-export (measure, export the whole history, measure again)");
        const exportMark = errors.length;
        const exportIdleSec = Number(opt("export-idle", "60"));
        const hopRounds = Number(opt("export-hops", "3"));
        // `--export-channels <idHex,…>`: the channels hopped between (the sidebar's rows are not links).
        const channelPaths = async () =>
          opt("export-channels", "").split(",").filter(Boolean).map((id) => `${communityPath}/${id}`);
        const measure = async (label) => {
          console.log(`  [${label}] idle ${exportIdleSec}s, switch-ins, channel hops`);
          await softNavigate(page, communityPath);
          await page.waitForTimeout(5000);
          const idle = await measureIdle(page, cdp, exportIdleSec);
          const switchInMs = [];
          for (let round = 0; round < 4; round++) {
            await softNavigate(page, "/dm");
            await page.waitForTimeout(1500);
            switchInMs.push(
              await page.evaluate(
                (path) =>
                  new Promise((done) => {
                    const start = performance.now();
                    history.pushState({}, "", path);
                    dispatchEvent(new PopStateEvent("popstate"));
                    const check = () => {
                      if (document.querySelector("main [data-scroll-anchor]")) done(Math.round(performance.now() - start));
                      else if (performance.now() - start > 15_000) done(-1);
                      else requestAnimationFrame(check);
                    };
                    requestAnimationFrame(check);
                  }),
                communityPath,
              ),
            );
            await page.waitForTimeout(2000);
          }
          const paths = await channelPaths();
          // Main-thread ms per hop, to the page going quiet (a fixed 1.5 s window each).
          const hopMs = [];
          const a = await metrics(cdp);
          const t = Date.now();
          for (let round = 0; round < hopRounds; round++) {
            for (const p of paths) {
              const before = (await metrics(cdp)).TaskDuration;
              await softNavigate(page, p);
              await page.waitForTimeout(1500);
              hopMs.push(Math.round(((await metrics(cdp)).TaskDuration - before) * 1000));
            }
          }
          const hops = cost(a, await metrics(cdp), (Date.now() - t) / 1000);
          const sorted = [...hopMs].sort((x, y) => x - y);
          const out = {
            idle,
            switchInMs,
            channels: paths.length,
            hopMs,
            hopMedianMs: sorted[Math.floor(sorted.length / 2)] ?? null,
            hopMaxMs: sorted.at(-1) ?? null,
            hops,
            heapFloorMB: await heapFloorMB(cdp),
          };
          console.log(
            `  [${label}] idle cpu ${idle.cpuPct}%  switch-in ${switchInMs.join("/")} ms  hop median ${out.hopMedianMs} ms max ${out.hopMaxMs} ms  heap floor ${out.heapFloorMB} MB  dom ${hops.domNodes}  listeners ${hops.listeners}`,
          );
          return out;
        };

        const before = await measure("before");

        await softNavigate(page, `${communityPath}/history`);
        const runBtn = page.getByRole("button", { name: /run audit/i });
        if (!(await until(page, () => runBtn.isEnabled(), 120_000))) throw new Error("Run audit never enabled");
        await page.getByRole("button", { name: /^all$/i }).click();
        const ea = await metrics(cdp);
        const et = Date.now();
        await runBtn.click();
        const dl = page.getByRole("button", { name: /download html/i });
        const exportMaxMin = Number(opt("export-max-min", "20"));
        // The view's progress line, every 30 s, so a stall shows where it is.
        let lastLog = 0;
        const finished = await until(page, async () => {
          if (Date.now() - lastLog > 30_000) {
            lastLog = Date.now();
            const line = await page.locator("[data-slot], div").filter({ has: page.locator(".animate-spin") }).last().textContent().catch(() => "");
            const m = await metrics(cdp);
            console.log(`    ${Math.round((Date.now() - et) / 1000)}s  ${(line ?? "").trim().slice(0, 120)}  heap ${Math.round(m.JSHeapUsedSize / 1048576)} MB`);
          }
          return dl.isVisible();
        }, exportMaxMin * 60_000);
        if (!finished) {
          save("live-export", { before, export: { stalledAfterSec: (Date.now() - et) / 1000 }, errors: errorsSince(exportMark), report: await report(page) });
          throw new Error("export never finished");
        }
        const auditSec = (Date.now() - et) / 1000;
        const ready = await page.locator("text=/ready to export/").first().textContent().catch(() => "");
        const download = page.waitForEvent("download", { timeout: 120_000 }).catch(() => undefined);
        const dt = Date.now();
        await dl.click();
        const file = await download;
        const downloadSec = (Date.now() - dt) / 1000;
        let bytes;
        if (file) {
          const path = resolve(OUT, "live-export.html");
          await file.saveAs(path).catch(() => undefined);
          try { bytes = readFileSync(path).length; } catch { /* ignore */ }
        }
        const exportCost = cost(ea, await metrics(cdp), (Date.now() - et) / 1000);
        const heapWithResult = await heapFloorMB(cdp);
        console.log(`  export: ${ready?.trim()} in ${Math.round(auditSec)}s, download ${downloadSec.toFixed(1)}s, ${bytes ?? "?"} bytes, heap floor with the result open ${heapWithResult} MB`);
        // Closed the way a user closes it.
        await page.keyboard.press("Escape");
        await page.waitForTimeout(1000);
        if (new URL(page.url()).pathname.endsWith("/history")) await softNavigate(page, communityPath);
        await page.waitForTimeout(5000);

        const after = await measure("after");

        await page.goto(communityPath);
        await perfReady(page);
        await page.waitForTimeout(30_000);
        const reloaded = await measure("after reload");

        save("live-export", {
          export: { ready, auditSec, downloadSec, bytes, cost: exportCost, heapFloorWithResultMB: heapWithResult },
          before,
          after,
          reloaded,
          errors: errorsSince(exportMark),
          report: await report(page),
        });
      }
    }
  }

  /** IndexedDB/Cache usage and the size of localStorage, for a populated profile. */
  const storageSize = () =>
    page.evaluate(async () => {
      const est = await navigator.storage.estimate().catch(() => ({}));
      let lsChars = 0;
      const lsTop = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const n = k.length + (localStorage.getItem(k) ?? "").length;
        lsChars += n;
        lsTop.push([k.replace(/[0-9a-f]{16,}/g, "…"), n]);
      }
      lsTop.sort((a, b) => b[1] - a[1]);
      return {
        usageMB: Math.round(((est.usage ?? 0) / 1048576) * 10) / 10,
        byType: Object.fromEntries(Object.entries(est.usageDetails ?? {}).map(([k, v]) => [k, Math.round((v / 1048576) * 10) / 10])),
        localStorageKB: Math.round(lsChars * 2 / 1024),
        localStorageKeys: localStorage.length,
        localStorageTop: lsTop.slice(0, 8),
      };
    });

  if (wants("store-fill")) {
    // A profile that has lived a while: joins the invites, opens each community, then
    // stays while the background history walks fill the store (--fill-min, 20).
    if (!USER_DATA) throw new Error("store-fill needs --user-data <dir>");
    const mark = storeMark() ?? { communities: [] };
    const invites = [INVITE, ...(opt("more-invites", "") ? readFileSync(opt("more-invites", ""), "utf8").split("\n") : [])]
      .map((l) => l.trim())
      .filter(Boolean);
    console.log(`\n▶ store-fill (${invites.length} invites, ${opt("fill-min", "20")} min)`);
    for (const url of invites) {
      const invite = new URL(url);
      if (mark.communities.some((c) => c.invitePath === invite.pathname)) continue;
      try {
        await page.goto(invite.pathname + invite.hash);
        const accept = page.getByRole("button", { name: /accept invite/i });
        if (!(await until(page, () => accept.isVisible(), 90_000))) throw new Error("no Accept");
        await accept.click();
        if (!(await until(page, async () => /^\/c\/[^/]+/.test(new URL(page.url()).pathname), 90_000))) throw new Error("join never landed");
        mark.communities.push({ invitePath: invite.pathname, path: new URL(page.url()).pathname.match(/^\/c\/[^/]+/)[0] });
        writeFileSync(STORE_MARK, JSON.stringify(mark));
        console.log(`  joined ${mark.communities.at(-1).path.slice(0, 14)}…`);
      } catch (e) {
        console.log(`  skipped an invite: ${e.message}`);
      }
    }
    // Joined by an earlier run: the communities this profile holds, by their stored icons.
    if (mark.communities.length === 0) {
      const ids = await page.evaluate(() => [...new Set(Object.keys(localStorage).map((k) => k.match(/^armada:c2icon:v2:([0-9a-f]{64})/)?.[1]).filter(Boolean))]);
      mark.communities = ids.map((id) => ({ invitePath: "", path: `/c/${id}` }));
      writeFileSync(STORE_MARK, JSON.stringify(mark));
      console.log(`  recovered ${ids.length} joined communities from the profile`);
    }
    for (const c of mark.communities) {
      await softNavigate(page, c.path);
      await page.waitForTimeout(20_000);
    }
    if (mark.communities[0]) await softNavigate(page, mark.communities[0].path);
    const fillMin = Number(opt("fill-min", "20"));
    for (let m = 0; m < fillMin; m += 5) {
      await page.waitForTimeout(Math.min(5, fillMin - m) * 60_000);
      console.log(`  ${Math.min(m + 5, fillMin)} min: ${JSON.stringify(await storageSize())}`);
    }
    mark.filledAt = new Date().toISOString();
    writeFileSync(STORE_MARK, JSON.stringify(mark));
    save("store-fill", { communities: mark.communities.length, storage: await storageSize(), errors: errors.slice(-20) });
  }

  if (wants("store-seed")) {
    // A large store without the network: --seed-communities seeded communities of
    // --seed-messages in #general and a quarter of that in each of seven more channels.
    if (!USER_DATA) throw new Error("store-seed needs --user-data <dir>");
    const mark = storeMark() ?? { communities: [] };
    const k = Number(opt("seed-communities", "10"));
    const n = Number(opt("seed-messages", "20000"));
    console.log(`\n▶ store-seed (${k} communities × ${n} + 7×${Math.round(n / 4)} messages)`);
    await page.goto("/e2e/concordSeed.html");
    await page.waitForFunction(() => Boolean(window.__armadaSeedConcord), null, { timeout: 60_000 });
    for (let i = 0; i < k; i++) {
      const at = Date.now();
      const seeded = await page.evaluate((p) => window.__armadaSeedConcord(p), {
        sk: Buffer.from(world.me.sk).toString("hex"),
        others: world.peers.slice(0, 30).map((p) => p.pubkey),
        channelSizes: [n, ...Array(7).fill(Math.round(n / 4))],
        lines: LINES,
        appendMembership: true,
      });
      mark.communities.push({ invitePath: "", path: `/c/${seeded.communityId}`, seeded: n });
      writeFileSync(STORE_MARK, JSON.stringify(mark));
      console.log(`  community ${i + 1}/${k} in ${Math.round((Date.now() - at) / 1000)} s`);
    }
    save("store-seed", { communities: mark.communities.length, storage: await storageSize() });
  }

  if (wants("store-boot")) {
    // A populated profile reopened: reload into its first community, then hop the rail.
    // `--offline` answers every REQ as an empty relay, so only the local store is measured.
    const mark = storeMark();
    if (!mark?.communities?.length) throw new Error("store-boot needs a profile store-fill made (--user-data)");
    console.log(`\n▶ store-boot (${mark.communities.length} communities${flag("offline") ? ", offline" : ""})`);
    const bootMark = errors.length;
    if (flag("offline")) answerLocally = true;
    const storage = await storageSize();
    console.log(`  storage: ${JSON.stringify(storage)}`);
    const paths = mark.communities.map((c) => c.path);
    const firstRowMs = async () =>
      page.evaluate(() => new Promise((done) => {
        const check = () => {
          if (document.querySelector("main [data-scroll-anchor]")) done(Math.round(performance.now()));
          else if (performance.now() > 60_000) done(-1);
          else requestAnimationFrame(check);
        };
        check();
      }));
    const boots = [];
    const { hot: bootHot } = await cpuProfile("store-boot", async () => {
    for (let i = 0; i < Number(opt("boots", "3")); i++) {
      consoleLines.push(`== boot ${i}`);
      await page.goto(paths[0]);
      const rowAt = await firstRowMs();
      if (i === 0) await page.screenshot({ path: resolve(OUT, "store-boot.png") }).catch(() => undefined);
      await page.waitForTimeout(60_000 - Math.max(0, rowAt));
      const m = await metrics(cdp);
      const zero = Object.fromEntries(Object.keys(m).map((k) => [k, 0]));
      const lt = await page.evaluate(() => window.__perfLongTasks ?? []);
      const boot = {
        firstRowMs: rowAt,
        cost60s: cost(zero, m, 60),
        longTasks: lt.length,
        longTaskMs: lt.reduce((a, b) => a + b, 0),
        longestMs: Math.max(0, ...lt),
        topStorage: (await report(page)).runtime?.topStorage ?? (await report(page)).boot?.aggregates?.slice(0, 8),
      };
      boots.push(boot);
      console.log(`  boot ${i}: first row ${rowAt} ms, cpu ${boot.cost60s.cpuPct}% of 60 s, ${boot.longTasks} long tasks (${boot.longTaskMs} ms, longest ${boot.longestMs})`);
    }
    });
    const switchInMs = [];
    for (let round = 0; round < 2; round++) {
      for (const p of paths.slice(1, 7).concat(paths[0])) {
        consoleLines.push(`== switch to ${p.slice(3, 11)}`);
        switchInMs.push(await page.evaluate((path) => new Promise((done) => {
          const start = performance.now();
          const before = document.querySelector("main [data-scroll-anchor]");
          history.pushState({}, "", path);
          dispatchEvent(new PopStateEvent("popstate"));
          const check = () => {
            const row = document.querySelector("main [data-scroll-anchor]");
            if (row && row !== before) done(Math.round(performance.now() - start));
            else if (performance.now() - start > 15_000) done(-1);
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }), p));
        await page.waitForTimeout(2000);
      }
    }
    const sorted = [...switchInMs].filter((x) => x >= 0).sort((a, b) => a - b);
    console.log(`  switch-in median ${sorted[Math.floor(sorted.length / 2)]} ms, max ${sorted.at(-1)} ms (${switchInMs.join("/")})`);
    await softNavigate(page, paths[0]);
    await page.waitForTimeout(5000);
    const idle = await measureIdle(page, cdp, Number(opt("idle", "60")));
    console.log(`  idle cpu ${idle.cpuPct}%, heap floor ${idle.heapFloorMB} MB, dom ${idle.domNodes}`);
    save("store-boot", { storage, boots, hot: bootHot, switchInMs, idle, errors: errorsSince(bootMark), report: await report(page) });
  }

  if (wants("discover")) {
    console.log(`\n▶ discover (${IDLE_SEC}s idle, live relays)`);
    const mark = errors.length;
    await page.goto("/discover");
    await perfReady(page);
    await until(page, async () => false, 15_000);
    const idle = await measureIdle(page, cdp, IDLE_SEC);
    save("discover", { idle, errors: errorsSince(mark), report: await report(page) });
  }

  if (wants("discover-all")) {
    console.log(`\n▶ discover-all (unfiltered world, scrolled to the end, live relays)`);
    const mark = errors.length;
    await page.evaluate(() => {
      const pk = localStorage.getItem("armada:active-pubkey");
      const key = `armada:app-config:${pk}`;
      const cur = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...cur, discoverAllContent: true }));
    });
    await page.goto("/discover");
    await perfReady(page);
    await resetCounters(page);
    const a = await metrics(cdp);
    const t = Date.now();
    // Each step reaches the infinite-scroll sentinel, so later pages load too.
    const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    const { hot } = await cpuProfile("discover-all", async () => {
      for (let i = 0; i < 30; i++) {
        await dismissRestore(page);
        await page.mouse.wheel(0, 1500);
        await page.waitForTimeout(1000);
      }
    });
    const b = await metrics(cdp);
    save("discover-all", { scroll: cost(a, b, (Date.now() - t) / 1000), hot, errors: errorsSince(mark), report: await report(page) });
  }
} finally {
  await browser.close();
  stopServer();
}

// ─── Summary ────────────────────────────────────────────────────────────────

for (const [name, r] of Object.entries(results)) {
  console.log(`\n══ ${name} ══`);
  const { report: rep, ...rest } = r;
  console.log(JSON.stringify(rest, null, 1));
  if (rep) console.log(JSON.stringify(digest(rep), null, 1));
}
console.log(`full reports: ${OUT}`);
process.exit(0);
