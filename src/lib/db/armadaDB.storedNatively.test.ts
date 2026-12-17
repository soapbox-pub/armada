// @vitest-environment node
/**
 * Whether ArmadaDB lives in a native store, which is what lets Settings › Storage
 * treat `armada:` IndexedDB databases as leftovers and offer to delete them. On the
 * web those databases ARE the store, whether opened on the page or in the worker.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ native: false, electron: false, worker: false }));

vi.mock("./NativeArmadaDB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./NativeArmadaDB")>()),
  hasNativeArmadaDB: () => platform.native,
}));
vi.mock("./ElectronArmadaDB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ElectronArmadaDB")>()),
  hasElectronArmadaDB: () => platform.electron,
}));
vi.mock("./WorkerArmadaDB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./WorkerArmadaDB")>()),
  canRunArmadaDbWorker: () => platform.worker,
}));

const { armadaDBStoredNatively } = await import("./armadaDB");

describe("armadaDBStoredNatively()", () => {
  beforeEach(() => {
    Object.assign(platform, { native: false, electron: false, worker: false });
  });

  it("is false on the web with the store in a worker, though that store is a NativeArmadaDB", () => {
    platform.worker = true;
    expect(armadaDBStoredNatively()).toBe(false);
  });

  it("is false on the web with the store on the page", () => {
    expect(armadaDBStoredNatively()).toBe(false);
  });

  it("is true on Android and iOS", () => {
    platform.native = true;
    expect(armadaDBStoredNatively()).toBe(true);
  });

  it("is true on desktop", () => {
    platform.electron = true;
    expect(armadaDBStoredNatively()).toBe(true);
  });
});
