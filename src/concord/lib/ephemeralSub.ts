/**
 * One standing kind-21059 REQ per relay, merged across channels. Presence (mounted
 * per sidebar row), reactions, and typing each tail a channel's stream address; a
 * REQ per (channel, relay) cost dozens of REQs at boot, and NostrBatcher can't
 * merge distinct authors. Each relay carries ONE `authors×N` REQ, reopened
 * (debounced) when the set changes; events demux by `event.pubkey` (the wrap
 * signer IS the stream address). Ephemeral wraps are never stored, so a reopen
 * gap only loses a heartbeat the next interval resends — but a REQ that is not
 * standing hears nothing at all, so one the relay ended (`CLOSED`, a lost
 * socket) is sent again, and so is one on a reopened socket (`relayReopen.ts`).
 */
import { KIND_WRAP_EPHEMERAL } from "@/concord/lib/kinds";
import { authorsReadableOn, onAuthorGateChange } from "@/concord/lib/streamAuth";
import { normalizeRelayUrl } from "@/lib/platform";
import { onRelayReopened } from "@/lib/relayReopen";

import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";

/** What this module needs of the app's Nostr client. */
interface EphemeralNostr {
  relay(url: string): {
    req(
      filters: NostrFilter[],
      opts?: { signal?: AbortSignal },
    ): AsyncIterable<unknown[]>;
  };
}

type Handler = (event: NostrEvent) => void;

interface RelayLine {
  nostr: EphemeralNostr;
  authors: Map<string, Set<Handler>>;
  controller?: AbortController;
  /** Sorted author set the open REQ was built from, to skip no-op reopens. */
  openedAuthors: string;
  timer?: ReturnType<typeof setTimeout>;
  /** A pending re-send of a REQ that ended or must be renewed. */
  retry?: ReturnType<typeof setTimeout>;
  /** Wait before re-sending a REQ the relay ended; doubles per end until a REQ has stood. */
  retryMs: number;
}

const lines = new Map<string, RelayLine>();

/** First wait before re-sending an ended REQ, and its ceiling. */
const RETRY_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** Standing this long resets the wait. Not an EOSE: a relay may send one before every `CLOSED`. */
const STOOD_MS = 30_000;

let watching = false;

/** Re-send every line's REQ on a reopened socket, or on a relay newly found gating authors. */
function watchRelays(): void {
  if (watching) return;
  watching = true;
  // A re-issued REQ can be swallowed by the fresh socket's NIP-42 handshake.
  onRelayReopened((url) => {
    const key = normalizeRelayUrl(url) ?? url;
    for (const [relay, line] of lines) {
      if ((normalizeRelayUrl(relay) ?? relay) === key) restart(relay, line, 0);
    }
  });
  onAuthorGateChange(() => {
    for (const [relay, line] of lines) restart(relay, line, 0);
  });
}

/** Drop `line`'s REQ and open a fresh one after `delayMs`. */
function restart(relay: string, line: RelayLine, delayMs: number): void {
  line.controller?.abort();
  line.controller = undefined;
  line.openedAuthors = "";
  clearTimeout(line.retry);
  line.retry = setTimeout(() => reopen(line.nostr, relay), Math.max(delayMs, REOPEN_MS));
}

/**
 * Wraps this client published and needs no echo of (its own typing): each relay
 * sends them back, and opening one costs a seal verify and two decryptions only
 * for every handler to discard it. Ids, bounded FIFO.
 */
const OWN_ECHOES_MAX = 256;
const ownEchoes = new Set<string>();

/** Drop the relays' echo of wrap `id`, which this client is about to publish. */
export function ignoreEcho(id: string): void {
  if (ownEchoes.size >= OWN_ECHOES_MAX) ownEchoes.delete(ownEchoes.values().next().value!);
  ownEchoes.add(id);
}

/** How long a (un)subscribe burst may grow before the REQ is (re)opened. */
const REOPEN_MS = 50;

/**
 * Tail ephemeral wraps authored by `author` (a channel's current stream pk) on
 * `relay`. Returns an unsubscribe. Handlers get raw 21059 wraps, only their own
 * channel's.
 */
export function subscribeEphemeral(
  nostr: EphemeralNostr,
  relay: string,
  author: string,
  handler: Handler,
): () => void {
  watchRelays();
  let line = lines.get(relay);
  if (!line) {
    line = { nostr, authors: new Map(), openedAuthors: "", retryMs: RETRY_MS };
    lines.set(relay, line);
  }
  line.nostr = nostr;
  let handlers = line.authors.get(author);
  if (!handlers) {
    handlers = new Set();
    line.authors.set(author, handlers);
  }
  handlers.add(handler);
  schedule(nostr, relay);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = lines.get(relay);
    if (!current) return;
    const set = current.authors.get(author);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) current.authors.delete(author);
    schedule(nostr, relay);
  };
}

function schedule(nostr: EphemeralNostr, relay: string): void {
  const line = lines.get(relay);
  if (!line || line.timer) return;
  line.timer = setTimeout(() => {
    line.timer = undefined;
    reopen(nostr, relay);
  }, REOPEN_MS);
}

function reopen(nostr: EphemeralNostr, relay: string): void {
  const line = lines.get(relay);
  if (!line) return;
  clearTimeout(line.retry);
  line.retry = undefined;

  if (line.authors.size === 0) {
    line.controller?.abort();
    lines.delete(relay);
    return;
  }

  // On a relay gating reads by author, one address we can't AUTH for refuses the whole REQ.
  const authors = authorsReadableOn(relay, [...line.authors.keys()]).sort();
  const key = authors.join(",");
  if (key === line.openedAuthors && line.controller) return;

  line.controller?.abort();
  line.controller = undefined;
  line.openedAuthors = key;
  if (authors.length === 0) return;

  const controller = new AbortController();
  line.controller = controller;
  const openedAt = Date.now();
  void (async () => {
    try {
      for await (const msg of nostr.relay(relay).req(
        [{ kinds: [KIND_WRAP_EPHEMERAL], authors }],
        { signal: controller.signal },
      )) {
        if (msg[0] !== "EVENT") continue;
        const event = msg[2] as NostrEvent;
        if (ownEchoes.has(event.id)) continue;
        // Demux strictly by wrap author.
        const handlers = lines.get(relay)?.authors.get(event.pubkey);
        if (!handlers) continue;
        for (const handler of [...handlers]) {
          try {
            handler(event);
          } catch {
            // One consumer's throw must not starve the others.
          }
        }
      }
    } catch {
      // Ended by abort or socket loss; handled below.
    }
    // The relay ended it (`CLOSED`, e.g. auth-required while AUTH was under way): ask again.
    if (controller.signal.aborted || lines.get(relay) !== line || line.controller !== controller) return;
    if (Date.now() - openedAt >= STOOD_MS) line.retryMs = RETRY_MS;
    const delay = line.retryMs;
    line.retryMs = Math.min(line.retryMs * 2, RETRY_MAX_MS);
    restart(relay, line, delay);
  })();
}
