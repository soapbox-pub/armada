#!/usr/bin/env node
/**
 * Release gate: a fresh install joining a large, restricted community, measured for
 * what it gets right AND what it costs, on this build against the last release.
 *
 *   node scripts/release-gate.mjs                       # working tree vs the newest tag
 *   node scripts/release-gate.mjs --base v0.69.13 --head v0.69.14
 *   node scripts/release-gate.mjs --runs 3 --window 240 --idle 120
 *
 * The world is built once, by the working tree's own code: a ranked community with
 * members who all posted, whose owner then turns "Require approval to post" on through
 * the real UI, so the writer keys every member needs are minted and delivered by the
 * production duties. Each Channel's access plane is then flooded with junk wraps above
 * those deliveries. Everything the app under test sees comes from three in-page relays
 * that disagree, so the same world works for any build back to the Concord protocol:
 *
 *   stale.invalid  never received the owner's gate (its control edits, the deliveries)
 *   slow.invalid   has everything, answers 3 s late
 *   flaky.invalid  has everything, answers every third REQ with CLOSED rate-limited
 *
 * Each connection delivers at --bandwidth KB/s (1000), so a large read takes the
 * time it would on a phone and a page can run past the app's own timeouts.
 *
 * Each run is a fresh install: log in as a member, accept the invite, open #general.
 * Measured: when the composer first says the posting key is on its way and when it
 * unlocks (accuracy); what the relays served in the first --settle seconds (300) after
 * the invite opened, the same span on every build; then REQs and bytes per idle minute
 * after it (cost).
 * Builds alternate run by run; a metric worse at the median than the base by more than
 * its tolerance fails the gate (exit 1). Reports go to perf-reports/release-gate*.json.
 *
 * Nothing here reaches a real relay: every socket the app opens is answered in-page.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from "nostr-tools";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const BASE = opt("base", git("describe", "--tags", "--abbrev=0"));
const HEAD = opt("head", "working tree");
const RUNS = Number(opt("runs", "2"));
const WINDOW_SEC = Number(opt("window", "240"));
const IDLE_SEC = Number(opt("idle", "120"));
/** Idle is measured only from this long after the invite opened: the first sync is over, on any build. */
const SETTLE_SEC = Number(opt("settle", "300"));
const MEMBERS = Number(opt("members", "60"));
const CHANNELS = Number(opt("channels", "4"));
const FLOOD = Number(opt("flood", "1000"));
/** Each flood wrap's payload, KB: a real plane delivery runs tens of KB. */
const FLOOD_KB = Number(opt("flood-kb", "20"));
/** What each relay connection delivers, KB/s: traffic costs time, as it does on a phone. */
const BANDWIDTH_KBPS = Number(opt("bandwidth", "1000"));
const OUT = resolve(root, "perf-reports");
const WORK = resolve(tmpdir(), "armada-release-gate");
const RELAYS = ["wss://stale.invalid", "wss://slow.invalid", "wss://flaky.invalid"];
const PENDING_TEXT = "Your key to post here is on its way.";
mkdirSync(OUT, { recursive: true });
mkdirSync(WORK, { recursive: true });

// ── Builds ───────────────────────────────────────────────────────────────────

/** A perf build (app + seed pages) of `ref` into its own directory; the working tree is built in place. */
function build(ref) {
  const out = resolve(WORK, `dist-${ref === "working tree" ? "head" : ref}`);
  if (flag("skip-build") && existsSync(join(out, "index.html"))) return out;
  let cwd = root;
  if (ref !== "working tree") {
    cwd = resolve(WORK, `src-${ref}`);
    if (!existsSync(cwd)) {
      git("worktree", "add", "-q", "--detach", cwd, ref);
      symlinkSync(resolve(root, "node_modules"), join(cwd, "node_modules"));
    }
  }
  console.log(`▶ building ${ref}`);
  const r = spawnSync("npx", ["vite", "build", "-l", "error", "-c", "vite.config.perf.ts", "--outDir", out, "--emptyOutDir"], {
    cwd,
    stdio: "inherit",
    env: { ...process.env, VITE_PROFILE: "1" },
  });
  if (r.status !== 0) throw new Error(`build of ${ref} failed`);
  return out;
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

/** A static server for one build, falling back to index.html as the SPA host does. */
function serve(dir, port) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = join(dir, path);
    if (!file.startsWith(dir) || !existsSync(file) || path.endsWith("/")) file = existsSync(join(dir, path, "index.html")) ? join(dir, path, "index.html") : join(dir, "index.html");
    try {
      const body = readFileSync(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((ok) => server.listen(port, () => ok({ origin: `http://localhost:${port}`, close: () => server.close() })));
}

// ── The in-page relays ───────────────────────────────────────────────────────

/** Installed before the app: every wss:// socket is answered here from `/__gate-world.json`. */
function installGateRelays({ bandwidthKBps }) {
  const Native = window.WebSocket;
  let db;
  const load = () =>
    (db ??= fetch("/__gate-world.json").then((r) => r.json()).then((w) => ({ events: w.events, notOnStale: new Set(w.notOnStale), pool: w.pool ?? [] })));
  /** A pooled payload's event as sent: its real content. */
  const expand = (e, pool) => (typeof e.content === "string" && e.content.startsWith("\u0000pool:") ? { ...e, content: pool[Number(e.content.slice(6))] } : e);
  const stats = (window.__gateStats = { byHost: {}, byAuthor: {}, published: [], reqs: [] });
  const host = (url) => new URL(url).hostname.split(".")[0];
  const tally = (h) => (stats.byHost[h] ??= { reqs: 0, closed: 0, events: 0, bytes: 0 });
  const matches = (e, f) =>
    (!f.ids || f.ids.includes(e.id)) &&
    (!f.authors || f.authors.includes(e.pubkey)) &&
    (!f.kinds || f.kinds.includes(e.kind)) &&
    (f.since === undefined || e.created_at >= f.since) &&
    (f.until === undefined || e.created_at <= f.until) &&
    Object.entries(f).filter(([k]) => k.startsWith("#")).every(([k, vals]) => e.tags.some((t) => t[0] === k.slice(1) && vals.includes(t[1])));
  const sockets = new Set();
  class GateRelay extends EventTarget {
    constructor(url) {
      super();
      this.subs = new Map();
      this.h = host(url);
      this.n = 0;
      sockets.add(this);
      Object.assign(this, { url, readyState: 0, protocol: "", extensions: "", binaryType: "blob", bufferedAmount: 0, onopen: null, onmessage: null, onclose: null, onerror: null });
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
      const data = JSON.stringify(msg);
      if (msg[0] === "EVENT") {
        const t = tally(this.h);
        t.events++;
        t.bytes += data.length;
        const a = msg[2]?.pubkey;
        if (a) stats.byAuthor[a] = (stats.byAuthor[a] ?? 0) + data.length;
      }
      // One link per connection: each message waits for the ones before it, then its own bytes.
      const now = performance.now();
      const start = Math.max(now + (this.h === "slow" ? 3000 : 0), this.busyUntil ?? 0);
      this.busyUntil = start + data.length / bandwidthKBps;
      setTimeout(() => {
        if (this.readyState === 1) this.emit(new MessageEvent("message", { data }));
      }, this.busyUntil - now);
    }
    send(raw) {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg[0] === "REQ") {
        const [, sub, ...filters] = msg;
        tally(this.h).reqs++;
        stats.reqs.push({ t: Math.round(performance.now()), h: this.h, sub, filters });
        if (this.h === "flaky" && ++this.n % 3 === 0) {
          tally(this.h).closed++;
          this.reply(["CLOSED", sub, "rate-limited: slow down"]);
          return;
        }
        this.subs.set(sub, filters);
        void load().then((d) => {
          const out = new Map();
          for (const f of filters) {
            let evs = d.events.filter((e) => matches(e, f) && !(this.h === "stale" && d.notOnStale.has(e.id)));
            evs.sort((a, b) => b.created_at - a.created_at);
            if (f.limit !== undefined) evs = evs.slice(0, f.limit);
            for (const e of evs) out.set(e.id, e);
          }
          for (const e of out.values()) this.reply(["EVENT", sub, expand(e, d.pool)]);
          this.reply(["EOSE", sub]);
        });
      } else if (msg[0] === "EVENT") {
        const e = msg[1];
        this.reply(["OK", e.id, true, ""]);
        void load().then((d) => {
          if (d.events.some((x) => x.id === e.id)) return;
          d.events.push(e);
          stats.published.push(e);
          for (const s of sockets) for (const [sub, fs] of s.subs) if (fs.some((f) => matches(e, f))) s.reply(["EVENT", sub, e]);
        });
      } else if (msg[0] === "CLOSE") {
        this.subs.delete(msg[1]);
      } else if (msg[0] === "AUTH") {
        this.reply(["OK", msg[1]?.id, true, ""]);
      }
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      sockets.delete(this);
      setTimeout(() => this.emit(new CloseEvent("close", { code, reason, wasClean: true })), 0);
    }
  }
  for (const [k, v] of Object.entries({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })) {
    GateRelay[k] = v;
    GateRelay.prototype[k] = v;
  }
  window.WebSocket = new Proxy(Native, {
    construct: (target, a) => (/^wss?:\/\/[^/]*\.invalid/.test(String(a[0])) ? new GateRelay(String(a[0])) : new target(...a)),
  });
}

/** A fresh context (fresh storage) on `origin`; its relays serve `holder.world`, read at each page load. */
async function newPage(browser, origin, holder) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: origin, serviceWorkers: "block" });
  // Nothing leaves the machine: only the build's own origin is reachable.
  await context.route(/^https?:\/\//, (route) => (route.request().url().startsWith(origin) ? route.fallback() : route.abort()));
  await context.route("**/__gate-world.json", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(holder.world) }));
  await context.addInitScript(installGateRelays, { bandwidthKBps: BANDWIDTH_KBPS });
  const page = await context.newPage();
  return { context, page };
}

async function login(page, sk) {
  const pubkey = getPublicKey(sk);
  // From the seed page, which runs no app: a logged-out app writes its own empty login back.
  if (!new URL(page.url()).pathname.startsWith("/e2e/")) await page.goto("/e2e/concordSeed.html");
  await page.evaluate(
    ([json, pk]) => {
      localStorage.setItem("armada:login", json);
      localStorage.setItem("armada:active-pubkey", pk);
      localStorage.setItem(`armada:relay-prompt-shown:${pk}`, "1");
    },
    [JSON.stringify([{ id: `nsec:${pubkey}`, type: "nsec", pubkey, createdAt: new Date().toISOString(), data: { nsec: nip19.nsecEncode(sk) } }]), pubkey],
  );
}

const until = async (fn, ms, step = 500) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
};

// ── The world ────────────────────────────────────────────────────────────────

/** `n` random bytes (getRandomValues caps one call at 64 KB). */
function randomBytesOf(n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65_536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65_536)));
  return out;
}

async function buildWorld(browser, origin) {
  const ownerSk = generateSecretKey();
  const memberSk = generateSecretKey();
  const hex = (b) => Buffer.from(b).toString("hex");
  // One context for the seed and the owner: the seed writes the owner's store.
  const holder = { world: { events: [], notOnStale: [] } };
  const { context, page } = await newPage(browser, origin, holder);
  await page.goto("/e2e/concordSeed.html");
  await page.waitForFunction(() => Boolean(window.__armadaGateWorld), null, { timeout: 120_000 });
  const lines = ["anyone up for the release later", "pushed the fix, can someone check", "lgtm", "looking into the relay issue now", "nice work on the sync"];
  const seeded = await page.evaluate((p) => window.__armadaGateWorld(p), {
    ownerSk: hex(ownerSk), memberSk: hex(memberSk), members: MEMBERS, channels: CHANNELS, relays: RELAYS, base: origin, lines,
  });
  console.log(`  world: ${seeded.events.length} events, ${MEMBERS + 1} members, ${CHANNELS} channels`);

  // The owner, its relays now holding the world so far, turns the gate on.
  holder.world = { events: seeded.events, notOnStale: [] };
  const owner = { context, page };
  await login(owner.page, ownerSk);
  await owner.page.goto(`/c/${seeded.communityId}/safety`);
  const toggle = owner.page.getByRole("switch", { name: "Require approval to post" });
  if (!(await until(() => toggle.isEnabled(), 120_000))) {
    await owner.page.screenshot({ path: resolve(OUT, "release-gate-owner.png") });
    throw new Error(`the owner never got the approval switch (at ${owner.page.url()}; see perf-reports/release-gate-owner.png)`);
  }
  await toggle.click();
  try {
    await owner.page.getByRole("button", { name: /^Turn on$/ }).waitFor({ timeout: 30_000 });
    // Offered only when some members haven't posted lately; every member here has.
    const everyone = owner.page.getByRole("button", { name: /^Everyone$/ });
    if (await everyone.isVisible()) await everyone.click();
  } catch (e) {
    await owner.page.screenshot({ path: resolve(OUT, "release-gate-owner.png"), fullPage: true });
    console.log("  buttons:", (await owner.page.getByRole("button").allInnerTexts()).filter(Boolean).slice(-25).join(" | "));
    console.log("  switch checked:", await toggle.getAttribute("aria-checked"), "dialogs:", await owner.page.getByRole("dialog").count());
    throw e;
  }
  const gateAt = Math.floor(Date.now() / 1000);
  await owner.page.getByRole("button", { name: /^Turn on$/ }).click();
  // Until the duties have delivered the keys: publishes quiet for 20 s.
  let last = -1;
  let quietSince = Date.now();
  const end = Date.now() + 300_000;
  while (Date.now() < end) {
    const n = await owner.page.evaluate(() => window.__gateStats.published.length);
    if (n !== last) {
      last = n;
      quietSince = Date.now();
    } else if (n > 0 && Date.now() - quietSince > 20_000) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const published = await owner.page.evaluate(() => window.__gateStats.published);
  await owner.context.close();
  if (published.length === 0) throw new Error("the gate published nothing");
  console.log(`  owner turned the gate on: ${published.length} event(s) published`);

  // A standing flood on every Channel's access plane, from the two days before: a whole
  // read pages through it, a read of what's new never sees it. (Future-dated junk would
  // land in every incremental read's window, which no relay serves.)
  // Signed over one of a few shared payloads, and carried as a reference to it: the page
  // expands it only as it sends, so the wire is real and the renderer holds a few.
  const pool = Array.from({ length: 8 }, () => Buffer.from(randomBytesOf(FLOOD_KB * 1024)).toString("base64"));
  const flood = [];
  for (const plane of seeded.planes) {
    const sk = Uint8Array.from(Buffer.from(plane.sk, "hex"));
    for (let i = 0; i < FLOOD; i++) {
      const k = i % pool.length;
      const e = finalizeEvent({ kind: 1059, content: pool[k], tags: [["p", getPublicKey(generateSecretKey())]], created_at: gateAt - 2 * 86_400 + Math.floor((i * 2 * 86_400) / FLOOD) }, sk);
      flood.push({ ...e, content: `\u0000pool:${k}` });
    }
  }
  return {
    world: { events: [...seeded.events, ...published, ...flood], notOnStale: published.map((e) => e.id), pool },
    memberSk: hex(memberSk),
    communityId: seeded.communityId,
    generalId: seeded.channelIds[0],
    invitePath: seeded.invitePath,
    planes: seeded.planes.map((p) => p.pk),
  };
}

// ── One run ──────────────────────────────────────────────────────────────────

async function run(browser, origin, w, label) {
  const { context, page } = await newPage(browser, origin, { world: w.world });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  // `--trace`: the app's sync trace, to name what each idle REQ came from.
  const trace = [];
  if (flag("trace")) {
    await page.addInitScript(() => localStorage.setItem("debugSync", "1"));
    page.on("console", (m) => {
      const text = m.text();
      if (text.includes("[sync")) trace.push(text.replace(/%c/g, "").replace(/color:\S+/g, ""));
    });
  }
  await login(page, Uint8Array.from(Buffer.from(w.memberSk, "hex")));
  // Timed from opening the link: an app that finds the member's Join first skips Accept.
  const t0 = Date.now();
  await page.goto(w.invitePath);
  const accept = page.getByRole("button", { name: /accept invite/i });
  const inside = async () => new URL(page.url()).pathname.startsWith("/c/");
  if (!(await until(async () => (await inside()) || (await accept.isVisible()), 90_000))) {
    await page.screenshot({ path: resolve(OUT, "release-gate-accept.png") });
    throw new Error(`${label}: neither Accept nor the community (see perf-reports/release-gate-accept.png)`);
  }
  if (!(await inside())) await accept.click();
  if (!(await until(async () => new URL(page.url()).pathname.startsWith("/c/"), 90_000))) throw new Error(`${label}: the join never landed`);
  await page.goto(`/c/${w.communityId}/${w.generalId}`);

  let pendingAt;
  let openAt;
  const textbox = page.locator("main [contenteditable='true'], main textarea").first();
  await until(async () => {
    const pending = await page.getByText(PENDING_TEXT, { exact: false }).first().isVisible().catch(() => false);
    const open = !pending && (await textbox.isVisible().catch(() => false));
    if (pending && pendingAt === undefined) pendingAt = Date.now() - t0;
    if (open && pendingAt !== undefined) openAt = Date.now() - t0;
    return openAt !== undefined;
  }, WINDOW_SEC * 1000);
  // The same span on every build, however soon it could post: what the first minutes cost.
  await page.waitForTimeout(Math.max(0, t0 + SETTLE_SEC * 1000 - Date.now()));
  const joined = await page.evaluate(() => window.__gateStats.byHost);

  await page.evaluate(() => {
    window.__gateStats.byHost = {};
    window.__gateStats.byAuthor = {};
    window.__gateStats.reqs = [];
  });
  await page.waitForTimeout(IDLE_SEC * 1000);
  const idle = await page.evaluate(() => window.__gateStats.byHost);
  const byAuthor = await page.evaluate(() => window.__gateStats.byAuthor);
  // Every REQ sent while idle, to name what keeps reading.
  const idleReqs = await page.evaluate(() => window.__gateStats.reqs);
  writeFileSync(resolve(OUT, `release-gate-idle-reqs-${label.replace(/[^\w.-]+/g, "_")}.json`), JSON.stringify(idleReqs, null, 1));
  if (flag("trace")) writeFileSync(resolve(OUT, `release-gate-trace-${label.replace(/[^\w.-]+/g, "_")}.log`), trace.join("\n"));
  // What the idle bytes were: each access plane by Channel, anything else by author.
  const planeOf = new Map(w.planes.map((pk, i) => [pk, `plane ${i}`]));
  const idleByAuthor = Object.entries(byAuthor)
    .map(([pk, bytes]) => [planeOf.get(pk) ?? pk.slice(0, 8), Math.round((bytes * 60) / IDLE_SEC / 1000)])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  await context.close();

  const sum = (by, k) => Object.values(by).reduce((s, h) => s + h[k], 0);
  const perMin = (n) => Math.round((n * 60) / IDLE_SEC);
  const r = {
    label,
    keyPendingSec: pendingAt === undefined ? null : Math.round(pendingAt / 100) / 10,
    postUnlockedSec: openAt === undefined ? null : Math.round(openAt / 100) / 10,
    settleReqs: sum(joined, "reqs"),
    settleMB: Math.round(sum(joined, "bytes") / 1e5) / 10,
    idleReqsPerMin: perMin(sum(idle, "reqs")),
    idleKBPerMin: perMin(Math.round(sum(idle, "bytes") / 1e3)),
    idleByHost: idle,
    idleKBPerMinByAuthor: idleByAuthor,
    errors: errors.slice(0, 5),
  };
  console.log(`    idle KB/min by author: ${idleByAuthor.map(([k, v]) => `${k} ${v}`).join(", ")}`);
  console.log(`  ${label}: key pending ${r.keyPendingSec ?? "never"}s, posting unlocked ${r.postUnlockedSec ?? `NEVER (${WINDOW_SEC}s)`}s; first ${SETTLE_SEC}s ${r.settleReqs} REQs ${r.settleMB} MB; idle ${r.idleReqsPerMin} REQs/min ${r.idleKBPerMin} KB/min`);
  return r;
}

// ── Gate ─────────────────────────────────────────────────────────────────────

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length === 0 ? NaN : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return Math.round(m * 10) / 10;
};

/** name, how a run scores (higher is worse), and how much worse than the base fails: a ratio AND an absolute floor. */
const CHECKS = [
  ["posting unlocked (s)", (r) => r.postUnlockedSec ?? WINDOW_SEC * 2, 1.25, 5],
  ["idle REQs/min", (r) => r.idleReqsPerMin, 1.25, 10],
  ["idle KB/min", (r) => r.idleKBPerMin, 1.25, 200],
  [`MB in the first ${SETTLE_SEC}s`, (r) => r.settleMB, 1.25, 2],
];

// The world is always built by the working tree's seed page; the builds measured are any two refs.
const worldDir = build("working tree");
const headDir = HEAD === "working tree" ? worldDir : build(HEAD);
const baseDir = BASE === "working tree" ? worldDir : build(BASE);
const builder = await serve(worldDir, 8391);
const servers = { [BASE]: await serve(baseDir, 8392) };
if (HEAD !== BASE) servers[HEAD] = await serve(headDir, 8393);
const browser = await chromium.launch();
let failed = false;
try {
  console.log("▶ building the world (working tree's seed page)");
  const worldBuild = flag("world") && existsSync(resolve(OUT, "release-gate-world.json"))
    ? JSON.parse(readFileSync(resolve(OUT, "release-gate-world.json"), "utf8"))
    : await buildWorld(browser, builder.origin);
  writeFileSync(resolve(OUT, "release-gate-world.json"), JSON.stringify(worldBuild));

  const results = { base: [], head: [] };
  const sides = { base: BASE, head: HEAD };
  for (let i = 0; i < RUNS; i++) {
    for (const side of i % 2 ? ["head", "base"] : ["base", "head"]) {
      results[side].push(await run(browser, servers[sides[side]].origin, worldBuild, `${side} ${sides[side]} #${i + 1}`));
    }
  }

  console.log(`\n${"metric".padEnd(24)}${BASE.padStart(14)}${HEAD.padStart(16)}  verdict`);
  const verdicts = [];
  for (const [name, score, ratio, floor] of CHECKS) {
    const b = median(results.base.map(score));
    const h = median(results.head.map(score));
    const worse = h > b * ratio && h - b > floor;
    if (worse) failed = true;
    verdicts.push({ name, base: b, head: h, worse });
    console.log(`${name.padEnd(24)}${String(b).padStart(14)}${String(h).padStart(16)}  ${worse ? "WORSE" : "ok"}`);
  }
  writeFileSync(resolve(OUT, "release-gate.json"), JSON.stringify({ base: BASE, head: HEAD, runs: results, verdicts }, null, 2));
  console.log(failed ? "\n✗ release gate FAILED" : "\n✓ release gate passed");
} finally {
  await browser.close();
  builder.close();
  for (const s of Object.values(servers)) s.close();
  if (!flag("keep-worktrees")) {
    for (const ref of [BASE, HEAD]) {
      const dir = resolve(WORK, `src-${ref}`);
      if (ref !== "working tree" && existsSync(dir)) {
        git("worktree", "remove", "--force", dir);
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
}
process.exit(failed ? 1 : 0);
