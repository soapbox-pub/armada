import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { scrubMessageFromQueries, tombstoneAuthorInQueries } from "@/lib/scrubQueryCache";

/** A cached DM pin list as `queryDm17Pins` answers it. */
function pinsCache() {
  const client = new QueryClient();
  const pin = (rumorId: string, author: string, content: string) =>
    ({ rumorId, author, kind: 14, content, tags: [["p", "me"]], createdAt: 1, peers: [author], wrapId: "", pinnedBy: author, pinnedAt: 2 });
  client.setQueryData(["dm17", "pins", "me", "ana"], [pin("kept", "ana", "hello"), pin("gone", "ana", "secret")]);
  return client;
}

describe("scrubQueryCache", () => {
  it("drops a message removed from the device out of a DM's cached pins", () => {
    const client = pinsCache();
    scrubMessageFromQueries(client, "gone");
    expect(client.getQueryData<{ rumorId: string }[]>(["dm17", "pins", "me", "ana"])!.map((p) => p.rumorId)).toEqual(["kept"]);
  });

  it("empties a banned author's pinned messages", () => {
    const client = pinsCache();
    tombstoneAuthorInQueries(client, "ana", new Set(["p"]));
    expect(client.getQueryData<{ content: string }[]>(["dm17", "pins", "me", "ana"])!.map((p) => p.content)).toEqual(["", ""]);
  });
});
