import { render, screen } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KIND_SEAL_ENCRYPTED, KIND_SEAL_PLAINTEXT } from "@/concord/lib/kinds";

vi.mock("@nostrify/react/login", () => ({
  useNostrLogin: () => ({ logins: [{ pubkey: "a".repeat(64) }] }),
}));

const COMMUNITY = "c".repeat(64);
const CONTROL_SEAL = `c2seal:${COMMUNITY}:${"1".repeat(64)}`;
const CHAT_SEAL = `c2seal:${COMMUNITY}:${"2".repeat(64)}`;
const MEMO = "plane-seen-wraps:0";

async function load() {
  vi.resetModules();
  const { getArmadaDB } = await import("@/lib/db/armadaDB");
  const migrations = await import("@/lib/db/migrations");
  const schema = await import("@/lib/db/schema");
  const { DBMigrationGate } = await import("./DBMigrationGate");
  return { ...migrations, ...schema, kv: getArmadaDB().kv, DBMigrationGate };
}

/** This build's own keys, as a login's first Control sweep writes them. */
async function firstSweep(kv: Awaited<ReturnType<typeof load>>["kv"]): Promise<void> {
  await kv.set(MEMO, "x".repeat(64));
  await kv.set(CONTROL_SEAL, { kind: KIND_SEAL_PLAINTEXT, content: "edition" });
}

describe("DBMigrationGate", { timeout: 30_000 }, () => {
  beforeEach(() => {
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  });

  it("stays down at the first login after a data clear, leaving the login's sweep memos alone", async () => {
    const { checkUpgradesAtBoot, kv, DBMigrationGate, ARMADA_DB_VERSION, SCHEMA_VERSION_KEY } = await load();

    // The page boots signed out over the emptied store (`main.tsx`).
    await checkUpgradesAtBoot();
    // Then the login: its first sweep writes before the gate mounts.
    await firstSweep(kv);
    render(<DBMigrationGate />);
    await checkUpgradesAtBoot();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.queryByRole("status")).toBeNull();
    expect(await kv.get(MEMO)).toBe("x".repeat(64));
    expect(await kv.get(SCHEMA_VERSION_KEY)).toBe(ARMADA_DB_VERSION);
  });

  it("runs only the steps owed at boot, not ones this page's own writes would match", async () => {
    const { checkUpgradesAtBoot, kv, DBMigrationGate, ARMADA_DB_VERSION, SCHEMA_VERSION_KEY } = await load();
    // An older build's chat seal (v8 owed), and no sweep memos (v6 not).
    await kv.set(CHAT_SEAL, { kind: KIND_SEAL_ENCRYPTED, content: "message" });
    await kv.set(SCHEMA_VERSION_KEY, 5);

    expect((await checkUpgradesAtBoot())?.schema.map((m) => m.to)).toEqual([8]);
    await firstSweep(kv);
    render(<DBMigrationGate />);

    expect(await screen.findByText("chat seals")).toBeInTheDocument();
    await vi.waitFor(async () => expect(await kv.get(SCHEMA_VERSION_KEY)).toBe(ARMADA_DB_VERSION));
    expect(await kv.get(CHAT_SEAL)).toBeUndefined();
    expect(await kv.get(CONTROL_SEAL)).toEqual({ kind: KIND_SEAL_PLAINTEXT, content: "edition" });
    expect(await kv.get(MEMO)).toBe("x".repeat(64));
  });
});
