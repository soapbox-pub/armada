import { IDBFactory } from "fake-indexeddb";
import { generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools/pure";
import { createRumor, createSeal, createWrap } from "nostr-tools/nip59";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseDmWrapRoute } from "@/lib/dmWrapRoute";
import { installServiceWorker, type PushRuntime } from "@/sw/worker";

afterEach(() => {
  vi.unstubAllGlobals();
});

function loadWorker() {
  const handlers = new Map<string, (event: unknown) => unknown>();
  const self = {
    location: { origin: "https://armada.buzz" },
    registration: {
      showNotification: vi.fn(async (_title: string, _options?: unknown) => undefined),
      pushManager: { getSubscription: async () => null, subscribe: vi.fn() },
    },
    clients: { matchAll: vi.fn(async () => []), claim: vi.fn(), openWindow: vi.fn(async () => null) },
    skipWaiting: vi.fn(),
    addEventListener(name: string, handler: (event: unknown) => unknown) {
      handlers.set(name, handler);
    },
  };
  vi.stubGlobal("self", self);
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("caches", { has: vi.fn(async () => false), keys: vi.fn(async () => []) });
  // A worker without the signer (a NIP-07 or bunker login): it can place a DM, not open it.
  const runtime: PushRuntime = {
    preparePush: async () => undefined,
    pushScope: () => "dm",
    openConfig: async () => null,
    verifyEvent,
  };
  installServiceWorker(runtime);

  async function dispatch(name: string, event: Record<string, unknown>): Promise<void> {
    let pending: Promise<unknown> | undefined;
    (handlers.get(name) as (e: unknown) => void)({ ...event, waitUntil: (p: Promise<unknown>) => { pending = p; } });
    await pending;
  }
  return { self, dispatch };
}

describe("a DM notification the worker could not open", () => {
  it("routes its tap to the wrap, for the page to open", async () => {
    const sender = generateSecretKey();
    const me = getPublicKey(generateSecretKey());
    const rumor = createRumor({ kind: 14, content: "hi", tags: [["p", me]] }, sender);
    const wrap = createWrap(createSeal(rumor, sender, me), me);
    const w = loadWorker();

    const payload = { $type: "napp.push.payload", event_id: wrap.id, event: wrap, relays: ["wss://relay.example"] };
    await w.dispatch("push", { data: { json: () => JSON.parse(JSON.stringify(payload)), text: () => "" } });

    expect(w.self.registration.showNotification).toHaveBeenCalledTimes(1);
    const data = (w.self.registration.showNotification.mock.calls[0][1] as { data: { url: string } }).data;
    const [path, search] = data.url.split("?");
    expect(path).toBe("/dm");
    expect(parseDmWrapRoute(search)).toBe(wrap.id);

    await w.dispatch("notificationclick", { notification: { close: vi.fn(), data } });
    expect(w.self.clients.openWindow).toHaveBeenCalledWith(data.url);
  });
});

describe("parseDmWrapRoute", () => {
  it("reads only a well-formed event id", () => {
    const id = "ab".repeat(32);
    expect(parseDmWrapRoute(`?wrap=${id}`)).toBe(id);
    expect(parseDmWrapRoute(`?wrap=${id.toUpperCase()}`)).toBe(id);
    expect(parseDmWrapRoute("?wrap=nope")).toBeUndefined();
    expect(parseDmWrapRoute("")).toBeUndefined();
  });
});
