const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Windows: keep the logins readable when Chromium replaces safeStorage's key.
//
// safeStorage encrypts with an AES key held in userData's `Local State`,
// wrapped by DPAPI. When DPAPI can't unwrap it at launch (its master key is
// briefly unavailable after some Windows updates and sign-ins) or the file is
// damaged, Chromium silently writes a NEW key over it, and everything
// encrypted before is unreadable for good, though DPAPI is fine a minute later.
//
// So every wrapped key seen is kept, still wrapped, in KEPT_KEYS_FILE. A secret
// that won't decrypt is opened by a second, windowless Armada process whose
// throwaway profile holds a kept key: Chromium loads a key once per process, so
// this one can't switch, and its `Local State` is never written here. The
// plaintext comes back over that process's stdout pipe and is not put on disk.

const KEPT_KEYS_FILE = "secret-keys.json";
const MAX_KEPT_KEYS = 8;
const UNLOCK_ARG = "--armada-unlock-secret=";
const UNLOCK_TIMEOUT_MS = 10_000;
const SECRET_FILE = "secret";
const OUTPUT = /<armada-secret>([A-Za-z0-9+/=]*)<\/armada-secret>/;

/** The DPAPI-wrapped key in `Local State`, or null when absent or damaged. */
function readStateKey(userDataPath) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(userDataPath, "Local State"), "utf8"));
    const key = state?.os_crypt?.encrypted_key;
    return typeof key === "string" && key ? key : null;
  } catch {
    return null;
  }
}

/** The kept keys, newest first. */
function readKeptKeys(userDataPath) {
  try {
    const { keys } = JSON.parse(fs.readFileSync(path.join(userDataPath, KEPT_KEYS_FILE), "utf8"));
    return Array.isArray(keys) ? keys.filter((key) => typeof key === "string" && key) : [];
  } catch {
    return [];
  }
}

/** Keep the key `Local State` holds now. Returns whether it was new. */
function keepStateKey(userDataPath) {
  const key = readStateKey(userDataPath);
  if (!key) return false;
  const kept = readKeptKeys(userDataPath);
  if (kept.includes(key)) return false;
  const file = path.join(userDataPath, KEPT_KEYS_FILE);
  const staged = `${file}.tmp`;
  try {
    // Synced before the rename: a power cut is one of the ways `Local State` is lost.
    const fd = fs.openSync(staged, "w", 0o600);
    try {
      fs.writeSync(fd, JSON.stringify({ v: 1, keys: [key, ...kept].slice(0, MAX_KEPT_KEYS) }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(staged, file);
    return true;
  } catch (error) {
    console.warn("[secrets] could not keep the encryption key", error);
    return false;
  }
}

/** Decrypt `ciphertext` (base64) under one wrapped key, in a process of its own. Null when it can't. */
async function unlockWithKey(ciphertext, key, { execPath, execArgs = [], spawn, timeoutMs }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "armada-unlock-"));
  try {
    fs.writeFileSync(path.join(dir, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: key } }));
    fs.writeFileSync(path.join(dir, SECRET_FILE), ciphertext);
    const stdout = await new Promise((resolve) => {
      const child = spawn(execPath, [...execArgs, `${UNLOCK_ARG}${dir}`], {
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        timeout: timeoutMs,
      });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.on("error", () => resolve(""));
      child.on("close", () => resolve(out));
    });
    const match = OUTPUT.exec(stdout);
    return match ? Buffer.from(match[1], "base64").toString("utf8") : null;
  } finally {
    // The child's own helpers can hold files for a moment after it exits.
    fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}

/**
 * Decrypt a secret the current key can't, with each other key kept. Null when
 * none opens it, which may only mean DPAPI isn't ready: worth asking again.
 */
async function unlockWithKeptKeys(ciphertext, {
  userDataPath,
  execPath = process.execPath,
  execArgs = [],
  spawn = childProcess.spawn,
  timeoutMs = UNLOCK_TIMEOUT_MS,
}) {
  // The key on disk is tried too: where Chromium has just replaced a key in
  // memory, `Local State` holds the old one until its next write.
  for (const key of readKeptKeys(userDataPath)) {
    try {
      const plaintext = await unlockWithKey(ciphertext, key, { execPath, execArgs, spawn, timeoutMs });
      if (plaintext !== null) return plaintext;
    } catch (error) {
      console.warn("[secrets] unlock process failed", error);
    }
  }
  return null;
}

/** The throwaway profile this process was started to unlock a secret in, or null. */
function unlockDirectory(argv) {
  const arg = argv.find((value) => value.startsWith(UNLOCK_ARG));
  return arg ? arg.slice(UNLOCK_ARG.length) : null;
}

/** The unlock process. Synchronous up to readiness: Chromium reads `Local State` once main.js has run. */
function runUnlockProcess(dir, { app, safeStorage }) {
  app.setPath("userData", dir);
  app.disableHardwareAcceleration();
  app.whenReady().then(() => {
    try {
      const ciphertext = fs.readFileSync(path.join(dir, SECRET_FILE), "utf8");
      const plaintext = safeStorage.decryptString(Buffer.from(ciphertext, "base64"));
      fs.writeSync(1, `<armada-secret>${Buffer.from(plaintext, "utf8").toString("base64")}</armada-secret>`);
      app.exit(0);
    } catch {
      app.exit(3);
    }
  });
}

module.exports = {
  KEPT_KEYS_FILE,
  MAX_KEPT_KEYS,
  keepStateKey,
  readKeptKeys,
  runUnlockProcess,
  unlockDirectory,
  unlockWithKeptKeys,
};
