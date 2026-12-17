import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const usage = vi.fn();
const storedNatively = vi.fn(() => false);
vi.mock("@/lib/db/armadaDB", () => ({
  ARMADA_DB_NAME: "armada",
  armadaDBStoredNatively: () => storedNatively(),
  getArmadaDB: () => ({ usage }),
}));
vi.mock("@/concord/lib/image", () => ({
  communityImageCacheUsage: vi.fn(async () => ({ entries: 2, bytes: 300 })),
  clearCommunityImageCache: vi.fn(async () => {}),
}));
vi.mock("@/lib/mediaCache", () => ({
  mediaCacheUsage: vi.fn(() => ({ entries: 3, bytes: 1000 })),
  clearMediaCache: vi.fn(async () => {}),
}));

import { clearCommunityImageCache } from "@/concord/lib/image";
import { clearMediaCache } from "@/lib/mediaCache";
import { clearStorage, dataRows, measureStorage, remainderRow, tenantRow } from "@/lib/storageUsage";

describe("tenantRow()", () => {
  it("files each tenant under what its data is", () => {
    expect(tenantRow("dm17:abc")).toBe("dms");
    expect(tenantRow("c2:abc")).toBe("communities");
    expect(tenantRow("c2park")).toBe("communities");
    expect(tenantRow("nip29:wss://relay.example")).toBe("servers");
    expect(tenantRow("main")).toBe("profiles");
    expect(tenantRow("svc")).toBe("otherData");
  });
});

describe("dataRows()", () => {
  it("sums tenants into rows and adds the settings row", () => {
    const rows = dataRows(
      {
        tenants: [
          { id: "c2:a", rumors: 2, bytes: 100 },
          { id: "c2:b", rumors: 3, bytes: 50 },
          { id: "main", rumors: 1, bytes: 10 },
        ],
        kv: { entries: 4, bytes: 40 },
      },
      6,
    );
    expect(rows).toEqual([
      { id: "dms", count: 0, bytes: 0, clearable: false },
      { id: "communities", count: 5, bytes: 150, clearable: false },
      { id: "servers", count: 0, bytes: 0, clearable: false },
      { id: "profiles", count: 1, bytes: 10, clearable: false },
      { id: "settings", bytes: 46, clearable: false },
    ]);
  });

  it("breaks settings and sync state into localStorage and the KV's groups, largest first", () => {
    const rows = dataRows(
      {
        tenants: [],
        kv: {
          entries: 3,
          bytes: 90,
          groups: [
            { group: "c2seal", entries: 2, bytes: 80 },
            { group: "draft", entries: 1, bytes: 10 },
          ],
        },
      },
      30,
    );
    expect(rows.find((r) => r.id === "settings")).toEqual({
      id: "settings",
      bytes: 120,
      clearable: false,
      parts: [
        { id: "c2seal", bytes: 80, entries: 2 },
        { id: "localStorage", bytes: 30 },
        { id: "draft", bytes: 10, entries: 1 },
      ],
    });
  });

  it("leaves a row unsized when the engine couldn't size a tenant in it", () => {
    const rows = dataRows({ tenants: [{ id: "dm17:a", rumors: 2 }, { id: "svc", rumors: 1 }] }, 0);
    expect(rows.find((r) => r.id === "dms")).toEqual({ id: "dms", count: 2, bytes: undefined, clearable: false });
    expect(rows.find((r) => r.id === "otherData")?.count).toBe(1);
  });
});

describe("remainderRow()", () => {
  it("is what the total holds beyond every row", () => {
    expect(remainderRow(1000, [{ id: "media", bytes: 300, clearable: true }, { id: "dms", bytes: 200, clearable: false }]))
      .toEqual({ id: "other", bytes: 500, clearable: false });
  });

  it("still covers the gap when message rows are unsized, and says it holds them", () => {
    const rows = [
      { id: "media", bytes: 20_000_000, clearable: true },
      { id: "dms", count: 400, clearable: false },
      { id: "settings", bytes: 15_000_000, clearable: false },
    ] as const;
    expect(remainderRow(60_000_000, rows)).toEqual({ id: "other", bytes: 25_000_000, clearable: false, includes: "messages" });
  });

  it("says it holds unmeasured data when only the leftovers of older versions are unsized", () => {
    expect(remainderRow(1000, [{ id: "legacy", clearable: true }, { id: "dms", bytes: 200, clearable: false }])?.includes).toBe("unmeasured");
  });

  it("is absent when nothing is left over or the total is unknown", () => {
    expect(remainderRow(400, [{ id: "media", bytes: 500, clearable: true }])).toBeUndefined();
    expect(remainderRow(undefined, [])).toBeUndefined();
  });
});

describe("measureStorage()", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", {
      storage: {
        estimate: async () => ({ usage: 5000, quota: 1_000_000 }),
        getDirectory: async () => ({ getDirectoryHandle: async () => { throw new DOMException("", "NotFoundError"); } }),
      },
    });
    usage.mockResolvedValue({ tenants: [{ id: "main", rumors: 1, bytes: 10 }], fileBytes: 2000 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists the web caches and adds the database file to the origin's usage", async () => {
    const report = await measureStorage();
    expect(report.caches).toEqual([
      { id: "media", bytes: 1000, count: 3, clearable: true },
      { id: "communityImages", bytes: 300, count: 2, clearable: true },
    ]);
    expect(report.data.find((r) => r.id === "profiles")).toMatchObject({ count: 1, bytes: 10 });
    expect(report.totalBytes).toBe(7000);
    expect(report.quotaBytes).toBe(1_000_000);
  });

  it("adds up on the web too, where IndexedDB can't size message rows", async () => {
    usage.mockResolvedValue({ tenants: [{ id: "dm17:a", rumors: 40 }], kv: { entries: 1, bytes: 200 } });
    const report = await measureStorage();
    expect(report.data.at(-1)).toEqual({ id: "other", bytes: 3500, clearable: false, includes: "messages" });
    const sum = [...report.caches, ...report.data].reduce((n, r) => n + (r.bytes ?? 0), 0);
    expect(sum).toBe(report.totalBytes);
  });

  it("adds one row for the rest of the total, so the rows add up to it", async () => {
    const report = await measureStorage();
    expect(report.data.at(-1)).toEqual({ id: "other", bytes: 5690, clearable: false });
    const sum = [...report.caches, ...report.data].reduce((n, r) => n + (r.bytes ?? 0), 0);
    expect(sum).toBe(report.totalBytes);
  });

  it("still answers when the database can't", async () => {
    usage.mockRejectedValue(new Error("closed"));
    const report = await measureStorage();
    expect(report.data.find((r) => r.id === "communities")?.count).toBe(0);
    expect(report.totalBytes).toBe(5000);
  });
});

describe("ArmadaDB's own IndexedDB databases", () => {
  const deleted: string[] = [];
  beforeEach(() => {
    deleted.length = 0;
    vi.stubGlobal("navigator", {
      storage: {
        estimate: async () => ({ usage: 900_000, quota: 1_000_000, usageDetails: { indexedDB: 800_000 } }),
        getDirectory: async () => ({ getDirectoryHandle: async () => { throw new DOMException("", "NotFoundError"); } }),
      },
    });
    vi.stubGlobal("indexedDB", {
      databases: async () => [{ name: "armada:kv" }, { name: "armada:t:main" }, { name: "armada-push-state" }],
      deleteDatabase: (name: string) => {
        deleted.push(name);
        const req = {} as IDBOpenDBRequest;
        queueMicrotask(() => req.onsuccess?.({} as Event));
        return req;
      },
    });
    usage.mockResolvedValue({ tenants: [{ id: "main", rumors: 1, bytes: 10 }], fileBytes: 2000 });
  });
  afterEach(() => {
    storedNatively.mockReturnValue(false);
    vi.unstubAllGlobals();
  });

  it("are leftovers, sized and clearable, once the data lives in a native store", async () => {
    storedNatively.mockReturnValue(true);
    const report = await measureStorage();
    expect(report.caches.find((r) => r.id === "legacy")).toEqual({ id: "legacy", bytes: 800_000, clearable: true });
    expect(report.data.find((r) => r.id === "other")?.bytes).toBe(900_000 + 2000 - 800_000 - 1000 - 300 - 10);

    await clearStorage("legacy");
    expect(deleted).toEqual(expect.arrayContaining(["armada:kv", "armada:t:main"]));
    expect(deleted).not.toContain("armada-push-state");
  });

  it("are the live store on the web, and never offered for clearing", async () => {
    const report = await measureStorage();
    expect(report.caches.find((r) => r.id === "legacy")).toBeUndefined();

    await clearStorage("legacy");
    expect(deleted.filter((name) => name.startsWith("armada:"))).toEqual([]);
  });
});

describe("clearStorage()", () => {
  it("clears the cache a row names", async () => {
    await clearStorage("media");
    await clearStorage("communityImages");
    expect(clearMediaCache).toHaveBeenCalled();
    expect(clearCommunityImageCache).toHaveBeenCalled();
  });

  it("refuses to clear message history", async () => {
    await expect(clearStorage("dms")).rejects.toThrow();
    await expect(clearStorage("profiles")).rejects.toThrow();
  });
});
