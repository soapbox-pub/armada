/// <reference lib="webworker" />

/** The web's ArmadaDB, off the page's thread: {@link openIndexedDBServer} per message. */

import { openIndexedDBServer, type DbWorkerRequest, type DbWorkerResponse, type IndexedDBServer } from "./indexedDBServer";

let server: IndexedDBServer | undefined;

self.onmessage = (event: MessageEvent<DbWorkerRequest>) => {
  const request = event.data;
  if ("init" in request) {
    server ??= openIndexedDBServer(request.init.name, request.init.fixedTenants);
    return;
  }
  void answer(request.id, request.op, request.payload);
};

async function answer(id: number, op: string, payload: Record<string, unknown> | undefined): Promise<void> {
  try {
    if (!server) throw new Error("ArmadaDB worker used before init");
    post({ id, result: await server.call(op, payload) });
  } catch (error) {
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
}

function post(response: DbWorkerResponse): void {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(response);
}
