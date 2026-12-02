/**
 * Writer-key delivery and storage, compared. `npm run bench:delivery`; parts by
 * BENCH_PART=count,timed,feedback (default all). Reports to perf-reports/delivery-bench.json.
 *
 *  count     every mechanism × storage × scenario on instant relays: what is downloaded,
 *            opened, decrypted and stored, and the CPU it costs.
 *  timed     the same reads over a link model (RTT, per-connection and per-device caps,
 *            the app's 25 s page timeout and its re-read schedule): time until postable.
 *  feedback  a week of rotations under presence- vs receipt-judged duties.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, vi } from "vitest";

import type { ArmadaDB } from "@/lib/db/types";

const holder = vi.hoisted(() => ({ db: undefined as unknown as import("@/lib/db/types").ArmadaDB }));
vi.mock("@/lib/db/armadaDB", () => ({
  ARMADA_DB_NAME: "armada",
  ARMADA_TENANTS: { main: "main", c2Park: "c2park", serviceQueue: "svc" },
  getArmadaDB: () => holder.db,
  presetIndexedDBArmadaDB: () => undefined,
  purgeArmadaDB: async () => undefined,
}));

const { clearAccessPlaneMemory } = await import("@/concord/hooks/useChannelAccess");
const { clearOpenedWrapMemory } = await import("@/concord/lib/stream");
const { _resetVerifyCacheForTests } = await import("@/lib/verifyCache");
const { clearRecentDecrypts } = await import("@/lib/decryptCache");
const { SqliteArmadaDB } = await import("@/lib/db/SqliteArmadaDB");
const { NodeSqlDriver } = await import("@/lib/db/nodeSqlDriver");
const { IndexedDBArmadaDB } = await import("@/lib/db/IndexedDBArmadaDB");
const { Relays } = await import("./net");
const { AccessStore, collect } = await import("./readers");
const { bunkerSigner, localSigner } = await import("./signers");
const { World } = await import("./world");
const { simulateFeedback } = await import("./feedback");

type Mech = "D1" | "D2" | "D3";
type Storage = "memory" | "persist-mine" | "persist-all";
type Scenario = "cold" | "rotation-open" | "rotation-closed" | "retry-after-restart";
type Engine = "sqlite" | "idb";
type LinkModel = { rttMs: number; perConnKBps: number; deviceKBps: number };

const RELAYS = ["wss://r1.bench", "wss://r2.bench", "wss://r3.bench", "wss://r4.bench", "wss://r5.bench"];
const PARTS = (process.env.BENCH_PART ?? "count,timed,feedback").split(",");
const WORLDS: Record<string, { members: number; channels: number; history: number; floodPerPlane?: number; floodKB?: number }> = {
  small: { members: 60, channels: 10, history: 3 },
  soapbox: { members: 586, channels: 18, history: 3 },
  "soapbox+flood": { members: 586, channels: 18, history: 3, floodPerPlane: 200, floodKB: 20 },
  // The release gate's hard case: the first relay never got the deliveries, only the flood.
  "soapbox+stale+flood": { members: 586, channels: 18, history: 3, floodPerPlane: 200, floodKB: 20 },
};
const staleFirst = (world: string) => world.includes("stale");
const PROFILES: Record<string, LinkModel> = {
  // The release gate's: per-connection only, so five relays get five times the pipe.
  "gate-like": { rttMs: 100, perConnKBps: 1000, deviceKBps: Infinity },
  // A phone on decent LTE: every relay shares one ~8 Mbit/s radio.
  phone: { rttMs: 150, perConnKBps: 1000, deviceKBps: 1000 },
  // A phone on a poor connection: ~2.4 Mbit/s shared.
  "phone-poor": { rttMs: 300, perConnKBps: 300, deviceKBps: 300 },
};

const tmp = mkdtempSync(join(tmpdir(), "armada-delivery-bench-"));
let dbSeq = 0;

function freshAppDB(): void {
  // The app's own store for this "device" (AppSigner's decrypt cache lives here).
  holder.db = new SqliteArmadaDB(new NodeSqlDriver(":memory:")) as unknown as ArmadaDB;
}

async function freshStore(engine: Engine): Promise<{ db: ArmadaDB; size: () => number; close: () => void }> {
  if (engine === "sqlite") {
    const file = join(tmp, `s${++dbSeq}.db`);
    const db = new SqliteArmadaDB(new NodeSqlDriver(file));
    await db.ready;
    const size = () => [file, `${file}-wal`].reduce((n, f) => n + (statSafe(f) ?? 0), 0);
    return { db: db as unknown as ArmadaDB, size, close: () => undefined };
  }
  const db = new IndexedDBArmadaDB(`bench-${++dbSeq}`);
  return { db: db as unknown as ArmadaDB, size: () => NaN, close: () => undefined };
}

function statSafe(f: string): number | undefined {
  try {
    return statSync(f).size;
  } catch {
    return undefined;
  }
}

/** What a device forgets on restart (memory), keeping its stores. */
function restart(): void {
  clearAccessPlaneMemory();
  clearOpenedWrapMemory();
  _resetVerifyCacheForTests();
  clearRecentDecrypts();
}

interface Built {
  world: InstanceType<typeof World>;
  /** Events per mechanism for rotations 1..history, and for the next one. */
  base: Record<Mech, import("@nostrify/nostrify").NostrEvent[]>;
  next: Record<Mech, import("@nostrify/nostrify").NostrEvent[]>;
  sizes: { d1PlaneWrapsPerRotation: number; d1WrapB: number; d2PerMemberB: number; d3PerWrapB: number; floodWraps: number };
}

async function build(name: string): Promise<Built> {
  const t = performance.now();
  const world = new World({ ...WORLDS[name], relays: RELAYS });
  const base: Built["base"] = { D1: [], D2: [], D3: [] };
  const next: Built["next"] = { D1: [], D2: [], D3: [] };
  let d2PerMemberB = 0;
  let d3PerWrapB = 0;
  let d1PerRot = 0;
  for (let r = 1; r <= world.opts.history + 1; r++) {
    const live = world.rotate();
    const into = r <= world.opts.history ? base : next;
    const d1 = await world.d1(live);
    d1PerRot = d1.length;
    into.D1.push(...d1);
    const d2 = await world.d2(live);
    d2PerMemberB = d2.perMemberBytes;
    into.D2.push(...d2.events);
    const d3 = await world.d3(live);
    d3PerWrapB = d3.perWrapBytes;
    into.D3.push(...d3.events);
  }
  const flood = await world.flood();
  base.D1.push(...flood);
  const sizes = {
    d1PlaneWrapsPerRotation: d1PerRot,
    d1WrapB: Math.round(base.D1.slice(0, d1PerRot).reduce((n, e) => n + JSON.stringify(e).length, 0) / Math.max(1, d1PerRot)),
    d2PerMemberB,
    d3PerWrapB,
    floodWraps: flood.length,
  };
  console.log(`[bench] built ${name} in ${((performance.now() - t) / 1000).toFixed(1)}s`, JSON.stringify(sizes));
  return { world, base, next, sizes };
}

interface Row {
  world: string;
  scenario: Scenario;
  mech: Mech;
  storage: Storage;
  engine: Engine | "-";
  signer: "local" | "bunker";
  profile: string;
  owed: number;
  unlocked: number;
  allUnlockedS: number | null;
  medianUnlockS: number | null;
  attempts: number;
  reqs: number;
  downloadedMB: number;
  abandonedMB: number;
  timeouts: number;
  wrapsOpened: number;
  /** Process CPU over the measured phase (this harness is single-threaded: crypto, parsing, the store). */
  cpuMs: number;
  signerCalls: number;
  signerMs: number;
  dbWrites: number;
  dbWriteMs: number;
  dbReadMs: number;
  dbKB: number | null;
}

async function run(b: Built, worldName: string, o: { mech: Mech; storage: Storage; engine: Engine; signer: "local" | "bunker"; scenario: Scenario; profile?: string; deadlineMs: number }): Promise<Row> {
  const { world } = b;
  freshAppDB();
  restart();
  const relays = new Relays(RELAYS);
  const reach = staleFirst(worldName) ? RELAYS.slice(1) : RELAYS;
  const flood = b.base[o.mech].slice(-b.sizes.floodWraps || b.base[o.mech].length);
  relays.publish(staleFirst(worldName) ? b.base[o.mech].slice(0, -b.sizes.floodWraps || undefined) : b.base[o.mech], reach);
  if (staleFirst(worldName) && b.sizes.floodWraps) relays.publish(flood, RELAYS);
  const store = o.storage === "memory" ? undefined : await freshStore(o.engine);
  const access = store ? new AccessStore(store.db, o.storage as Exclude<Storage, "memory">) : undefined;
  const signer = o.signer === "local" ? localSigner(world.meSk) : bunkerSigner(world.meSk, 300);
  const h = world.opts.history;
  const ctx = (live: typeof world.rotations[number], deadlineMs: number) => ({ world, relays, signer: signer.signer, live, storage: o.storage, store: access, deadlineMs });

  // Everything before the measured phase runs on instant relays.
  if (o.scenario !== "cold") {
    if (o.scenario === "retry-after-restart") signer.failing.on = true;
    await collect(o.mech, ctx(world.rotations[h - 1], 0));
    signer.failing.on = false;
    if (o.scenario !== "rotation-open") restart();
    if (o.scenario.startsWith("rotation")) relays.publish(b.next[o.mech], reach);
  }
  const live = o.scenario.startsWith("rotation") ? world.rotations[h] : world.rotations[h - 1];
  relays.setLink(o.profile ? PROFILES[o.profile] : undefined);
  signer.upstream.calls = 0;
  signer.upstream.ms = 0;
  const cpu0 = process.cpuUsage();
  const out = await collect(o.mech, ctx(live, o.deadlineMs));
  const cpu = process.cpuUsage(cpu0);
  const times = [...out.unlockedAt.values()].sort((a, c) => a - c);
  const tr = relays.traffic;
  relays.setLink(undefined);
  return {
    world: worldName,
    scenario: o.scenario,
    mech: o.mech,
    storage: o.storage,
    engine: store ? o.engine : "-",
    signer: o.signer,
    profile: o.profile ?? "instant",
    owed: live.length,
    unlocked: out.unlockedAt.size,
    allUnlockedS: out.unlockedAt.size === live.length ? +(times.at(-1)! / 1000).toFixed(2) : null,
    medianUnlockS: times.length ? +(times[times.length >> 1] / 1000).toFixed(2) : null,
    attempts: out.attempts,
    reqs: tr.reqs,
    downloadedMB: +(tr.bytes / 1048576).toFixed(2),
    abandonedMB: +(tr.abandonedBytes / 1048576).toFixed(2),
    timeouts: tr.timeouts,
    wrapsOpened: out.wrapsOpened,
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    signerCalls: signer.upstream.calls,
    signerMs: Math.round(signer.upstream.ms),
    dbWrites: out.db.writes,
    dbWriteMs: Math.round(out.db.writeMs),
    dbReadMs: Math.round(out.db.readMs),
    dbKB: store ? Math.round(store.size() / 1024) || null : null,
  };
}

const COMBOS: Array<{ mech: Mech; storage: Storage }> = [
  { mech: "D1", storage: "memory" },
  { mech: "D1", storage: "persist-mine" },
  { mech: "D1", storage: "persist-all" },
  { mech: "D2", storage: "memory" },
  { mech: "D2", storage: "persist-mine" },
  { mech: "D3", storage: "memory" },
  { mech: "D3", storage: "persist-mine" },
];
const only = (name: string) => (process.env[name] ? new Set(process.env[name]!.split(",")) : undefined);
/** BENCH_SCENARIOS / BENCH_COMBOS (e.g. D1:memory) narrow the counting matrix. */
const SCENARIOS = ((s) => (s ? (["cold", "rotation-open", "rotation-closed", "retry-after-restart"] as Scenario[]).filter((x) => s.has(x)) : (["cold", "rotation-open", "rotation-closed", "retry-after-restart"] as Scenario[])))(only("BENCH_SCENARIOS"));
const comboFilter = only("BENCH_COMBOS");

const report: { rows: Row[]; sizes: Record<string, Built["sizes"]>; publish: Record<string, unknown>; feedback: unknown[] } = { rows: [], sizes: {}, publish: {}, feedback: [] };

function save(): void {
  mkdirSync("perf-reports", { recursive: true });
  writeFileSync("perf-reports/delivery-bench.json", JSON.stringify(report, null, 2));
}

function table(rows: Row[]): void {
  const cols: Array<keyof Row> = ["world", "scenario", "mech", "storage", "engine", "signer", "profile", "unlocked", "allUnlockedS", "attempts", "reqs", "downloadedMB", "abandonedMB", "timeouts", "wrapsOpened", "cpuMs", "signerCalls", "dbWrites", "dbWriteMs", "dbReadMs", "dbKB"];
  console.log(cols.join("\t"));
  for (const r of rows) console.log(cols.map((c) => (c === "unlocked" ? `${r.unlocked}/${r.owed}` : String(r[c]))).join("\t"));
}

/** What the deliverer publishes per community-wide rotation, per mechanism, to each relay. */
function publishCost(b: Built) {
  const n = b.world.opts.members;
  const c = b.world.opts.channels;
  return {
    D1: { wraps: b.sizes.d1PlaneWrapsPerRotation, MB: +((b.sizes.d1PlaneWrapsPerRotation * b.sizes.d1WrapB) / 1048576).toFixed(2), signerSeals: b.sizes.d1PlaneWrapsPerRotation },
    D2: { wraps: n, MB: +((n * b.sizes.d2PerMemberB) / 1048576).toFixed(2), signerSeals: n },
    D3: { wraps: n * c, MB: +((n * c * b.sizes.d3PerWrapB) / 1048576).toFixed(2), signerSeals: n * c },
    // A duty judging who is unserved reads everything it published.
    dutyReadMB: {
      D1: +((b.sizes.d1PlaneWrapsPerRotation * b.sizes.d1WrapB * b.world.opts.history) / 1048576).toFixed(2),
      D2: +((n * b.sizes.d2PerMemberB * b.world.opts.history) / 1048576).toFixed(2),
      D3: +((n * c * b.sizes.d3PerWrapB * b.world.opts.history) / 1048576).toFixed(2),
    },
  };
}

it("delivery and storage", { timeout: 6 * 3600_000 }, async () => {
  const built = new Map<string, Built>();
  const get = async (name: string) => built.get(name) ?? (built.set(name, await build(name)), built.get(name)!);

  if (PARTS.includes("count")) {
    const rows: Row[] = [];
    for (const name of (process.env.BENCH_WORLDS ?? "small,soapbox,soapbox+flood").split(",")) {
      const b = await get(name);
      report.sizes[name] = b.sizes;
      report.publish[name] = publishCost(b);
      for (const scenario of SCENARIOS) {
        for (const c of COMBOS) {
          if (name === "soapbox+flood" && c.mech !== "D1") continue;
          if (comboFilter && !comboFilter.has(`${c.mech}:${c.storage}`)) continue;
          rows.push(await run(b, name, { ...c, engine: "sqlite", signer: "local", scenario, deadlineMs: 0 }));
        }
      }
      // The two engines on what persisting costs.
      for (const storage of comboFilter ? [] : (["persist-mine", "persist-all"] as const)) {
        rows.push(await run(b, name, { mech: "D1", storage, engine: "idb", signer: "local", scenario: "cold", deadlineMs: 0 }));
      }
      report.rows.push(...rows.splice(0));
      table(report.rows.filter((r) => r.world === name));
      save();
    }
  }

  if (PARTS.includes("timed")) {
    const timedWorld = process.env.BENCH_TIMED_WORLD ?? "soapbox";
    const b = await get(timedWorld);
    const deadlineMs = Number(process.env.BENCH_DEADLINE_S ?? 180) * 1000;
    const rows: Row[] = [];
    for (const profile of (process.env.BENCH_PROFILES ?? "gate-like,phone,phone-poor").split(",")) {
      for (const scenario of SCENARIOS.filter((x) => x === "cold" || x === "rotation-closed")) {
        for (const c of [COMBOS[0], COMBOS[1], COMBOS[4], COMBOS[6]].filter((c) => !comboFilter || comboFilter.has(`${c.mech}:${c.storage}`))) {
          rows.push(await run(b, timedWorld, { ...c, engine: "sqlite", signer: "local", scenario, profile, deadlineMs }));
          console.log("[bench] timed", JSON.stringify(rows.at(-1)));
        }
      }
      // A bunker's latency on top, where it differs: per-Channel decrypts vs one keyring.
      for (const c of process.env.BENCH_BUNKER === "0" ? [] : [COMBOS[0], COMBOS[4]]) {
        rows.push(await run(b, timedWorld, { ...c, engine: "sqlite", signer: "bunker", scenario: "cold", profile, deadlineMs }));
        console.log("[bench] timed", JSON.stringify(rows.at(-1)));
      }
      report.rows.push(...rows.splice(0));
      save();
    }
    table(report.rows.filter((r) => r.profile !== "instant"));
  }

  if (PARTS.includes("feedback")) {
    const b = built.get("soapbox");
    const base = {
      members: 586,
      days: 7,
      rotationEveryH: 12,
      sessionGapH: 6,
      sessionMin: 20,
      managerGapH: 3,
      pTransient: 0.05,
      pBadBlob: 0.01,
      pLocalBlock: 0.005,
      receiptBytes: b?.sizes.d3PerWrapB ?? 2500,
      redeliveryBytes: b?.sizes.d3PerWrapB ?? 2500,
      seed: 7,
    };
    const variants: Array<[string, Partial<typeof base>]> = [
      ["baseline", {}],
      ["bad blobs 5%", { pBadBlob: 0.05 }],
      ["flaky signer 30%", { pTransient: 0.3 }],
      ["rotation every 2h", { rotationEveryH: 2 }],
      ["managers rarely online (12h)", { managerGapH: 12 }],
    ];
    for (const [name, v] of variants) {
      for (const rule of ["presence", "receipts"] as const) {
        const r = simulateFeedback(rule, { ...base, ...v });
        report.feedback.push({ variant: name, ...r });
        console.log("[bench] feedback", name, JSON.stringify(r));
      }
    }
    save();
  }
  rmSync(tmp, { recursive: true, force: true });
});
