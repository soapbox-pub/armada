// @vitest-environment node

import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { KEPT_KEYS_FILE, MAX_KEPT_KEYS, keepStateKey, readKeptKeys, unlockDirectory, unlockWithKeptKeys } =
  require("./secretKeys.js");

const profile = () => mkdtempSync(join(tmpdir(), "armada-keys-"));
const setKey = (dir, key) => writeFileSync(join(dir, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: key } }));

/** Stands in for the unlock process: opens `<key>:<text>` when its profile holds `<key>`. */
function fakeSpawn({ dpapiDown = () => false, hold } = {}) {
  return vi.fn((_execPath, args) => {
    const dir = unlockDirectory(args);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    const key = JSON.parse(readFileSync(join(dir, "Local State"), "utf8")).os_crypt.encrypted_key;
    const [under, text] = readFileSync(join(dir, "secret"), "utf8").split(":");
    if (hold) hold.push(dir);
    if (!dpapiDown() && under === key) {
      child.stdout.write(`noise\n<armada-secret>${Buffer.from(text).toString("base64")}</armada-secret>`);
    }
    child.stdout.end();
    child.stdout.on("end", () => child.emit("close", 0));
    return child;
  });
}

describe("kept safeStorage keys", () => {
  it("keeps each key once, newest first, across a replacement", () => {
    const dir = profile();
    setKey(dir, "K1");
    expect(keepStateKey(dir)).toBe(true);
    expect(keepStateKey(dir)).toBe(false);
    setKey(dir, "K2");
    keepStateKey(dir);
    expect(readKeptKeys(dir)).toEqual(["K2", "K1"]);
  });

  it("loses nothing when Local State is missing or zero-filled", () => {
    const dir = profile();
    setKey(dir, "K1");
    keepStateKey(dir);
    writeFileSync(join(dir, "Local State"), Buffer.alloc(300));
    expect(keepStateKey(dir)).toBe(false);
    expect(readKeptKeys(dir)).toEqual(["K1"]);
  });

  it("is bounded, and starts over from a damaged file", () => {
    const dir = profile();
    for (let i = 0; i < MAX_KEPT_KEYS + 3; i++) {
      setKey(dir, `K${i}`);
      keepStateKey(dir);
    }
    expect(readKeptKeys(dir)).toHaveLength(MAX_KEPT_KEYS);
    writeFileSync(join(dir, KEPT_KEYS_FILE), Buffer.alloc(50));
    expect(readKeptKeys(dir)).toEqual([]);
    expect(keepStateKey(dir)).toBe(true);
  });
});

describe("unlocking with a kept key", () => {
  it("opens a secret whose key was replaced, without touching Local State", async () => {
    const dir = profile();
    for (const key of ["K1", "K2"]) {
      setKey(dir, key);
      keepStateKey(dir);
    }
    const spawn = fakeSpawn();
    await expect(unlockWithKeptKeys("K1:nsec", { userDataPath: dir, spawn })).resolves.toBe("nsec");
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(readFileSync(join(dir, "Local State"), "utf8")).toContain("K2");
  });

  it("answers null while DPAPI is down and opens it once it is back", async () => {
    const dir = profile();
    setKey(dir, "K1");
    keepStateKey(dir);
    let down = true;
    const spawn = fakeSpawn({ dpapiDown: () => down });
    await expect(unlockWithKeptKeys("K1:nsec", { userDataPath: dir, spawn })).resolves.toBeNull();
    down = false;
    await expect(unlockWithKeptKeys("K1:nsec", { userDataPath: dir, spawn })).resolves.toBe("nsec");
  });

  it("starts nothing with no key kept, survives a failed launch, and removes its profile", async () => {
    const dir = profile();
    const spawn = fakeSpawn();
    await expect(unlockWithKeptKeys("K1:nsec", { userDataPath: dir, spawn })).resolves.toBeNull();
    expect(spawn).not.toHaveBeenCalled();

    setKey(dir, "K1");
    keepStateKey(dir);
    const failing = vi.fn(() => { throw new Error("blocked"); });
    await expect(unlockWithKeptKeys("K1:nsec", { userDataPath: dir, spawn: failing })).resolves.toBeNull();

    const hold = [];
    await unlockWithKeptKeys("K1:nsec", { userDataPath: dir, spawn: fakeSpawn({ hold }) });
    await vi.waitFor(() => expect(existsSync(hold[0])).toBe(false));
  });
});
