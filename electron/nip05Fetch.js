// A NIP-05 `/.well-known/nostr.json` for the page, which can't read one from a
// host that sends no CORS headers (Neocities, most static hosts) — the same
// request native clients make. Like imageFetch.js it answers only for public
// https hosts, by name and by what the name resolves to on a direct
// connection, never sends cookies and caps the size. Redirects are not
// followed (NIP-05): one comes back as its status.

const { publicHttps, resolvesPublic } = require("./imageFetch");

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;

/** Body text, or null past the cap. */
async function readText(res) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * `{ status, body }` of a public `https://<domain>/.well-known/nostr.json?name=…`,
 * `body` null unless a 200 within the cap; null when there was no answer or the
 * URL isn't one this fetches. Never throws.
 */
async function fetchNip05(raw, { fetchImpl = globalThis.fetch, resolveImpl } = {}) {
  const url = publicHttps(raw);
  if (!url || url.pathname !== "/.well-known/nostr.json" || url.port || url.username || url.password) return null;
  try {
    if (!(await resolvesPublic(url, resolveImpl))) return null;
    const res = await fetchImpl(url.href, {
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Accept: "application/json" },
    });
    if (res.status !== 200) {
      void res.body?.cancel().catch(() => {});
      return { status: res.status, body: null };
    }
    return { status: 200, body: await readText(res) };
  } catch {
    return null;
  }
}

module.exports = { fetchNip05 };
