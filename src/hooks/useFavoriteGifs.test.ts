// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  useFavoriteGifs,
  claimLegacyFavoriteGifs,
  completeLegacyFavoriteGifMigration,
  deleteFavoriteGifFolder,
  getFavoriteGifRecords,
  hydrateFavoriteGifRecords,
  LEGACY_FAVORITE_GIFS_KEY,
  parseFavoriteGifDoc,
  parseFavoriteGifShard,
  renameFavoriteGifFolder,
  resetFavoriteGifsCache,
  setFavoriteGifFolder,
  subscribeFavoriteGifChanges,
  toggleFavoriteGif,
  type FavoriteGifRecord,
  type FavoriteGifShard,
} from "@/hooks/useFavoriteGifs";
import type { GifResult } from "@/hooks/useGifSearch";

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { pubkey: "a".repeat(64) } }),
}));

const SELF = "a".repeat(64);

function gif(id: string): GifResult {
  return {
    id,
    title: `GIF ${id}`,
    url: `https://media.example/${id}.gif`,
    width: 320,
    height: 180,
  };
}

function record(id: string, favorite: boolean, updatedAt: number, operationId = id): FavoriteGifRecord {
  return { gif: gif(id), favorite, updatedAt, operationId };
}

function shard(deviceId: string, records: FavoriteGifRecord[]): FavoriteGifShard {
  return { version: 1, deviceId, records };
}

function hydrateFavoriteGifShards(pubkey: string, shards: FavoriteGifShard[]): void {
  hydrateFavoriteGifRecords(pubkey, shards.map((entry) => entry.records));
}

beforeEach(async () => {
  localStorage.clear();
  // The shards live in ArmadaDB's KV now, which `localStorage.clear()` doesn't
  // touch — the reset is what isolates one case from the next.
  await resetFavoriteGifsCache();
  vi.restoreAllMocks();
});

describe("favorite GIF cross-device merge", () => {
  it("unions favorites contributed by different device shards", () => {
    hydrateFavoriteGifShards(SELF, [
      shard("phone", [record("phone-only", true, 10)]),
      shard("desktop", [record("desktop-only", true, 20)]),
    ]);

    expect(getFavoriteGifRecords(SELF).filter((entry) => entry.favorite).map((entry) => entry.gif.id))
      .toEqual(["desktop-only", "phone-only"]);
  });

  it("uses the newest per-GIF operation so unfavorites propagate", () => {
    hydrateFavoriteGifShards(SELF, [
      shard("phone", [record("same", true, 10, "add")]),
      shard("desktop", [record("same", false, 20, "remove")]),
    ]);

    expect(getFavoriteGifRecords(SELF)).toEqual([record("same", false, 20, "remove")]);
  });

  // The shared document is the whole set, so a local toggle keeps what was restored.
  it("keeps restored records through the next local toggle", () => {
    hydrateFavoriteGifShards(SELF, [shard("other", [record("restored", true, 30)])]);
    toggleFavoriteGif(SELF, gif("new"));
    expect(getFavoriteGifRecords(SELF).map((entry) => entry.gif.id).sort())
      .toEqual(["new", "restored"]);
  });

  it("breaks same-clock conflicts deterministically on every device", async () => {
    const add = record("same", true, 10, "aaa");
    const remove = record("same", false, 10, "zzz");
    hydrateFavoriteGifShards(SELF, [shard("a", [add]), shard("b", [remove])]);
    expect(getFavoriteGifRecords(SELF)[0].favorite).toBe(false);

    await resetFavoriteGifsCache();
    localStorage.clear();
    hydrateFavoriteGifShards(SELF, [shard("b", [remove]), shard("a", [add])]);
    expect(getFavoriteGifRecords(SELF)[0].favorite).toBe(false);
  });
});

describe("legacy favorite GIF migration", () => {
  it("merges this device's old list with favorites already synced by another device", () => {
    localStorage.setItem(LEGACY_FAVORITE_GIFS_KEY, JSON.stringify([gif("old-local")]));
    hydrateFavoriteGifShards(SELF, [shard("other", [record("remote", true, 10)])]);

    expect(claimLegacyFavoriteGifs(SELF)).toEqual({ hadLegacy: true, changed: true });
    expect(getFavoriteGifRecords(SELF).filter((entry) => entry.favorite).map((entry) => entry.gif.id))
      .toEqual(["remote", "old-local"]);

    // Keep the source until the encrypted shard is signed and placed in the
    // durable publish outbox; a signer cancellation must remain retryable.
    expect(localStorage.getItem(LEGACY_FAVORITE_GIFS_KEY)).not.toBeNull();
    completeLegacyFavoriteGifMigration();
    expect(localStorage.getItem(LEGACY_FAVORITE_GIFS_KEY)).toBeNull();
  });

  it("does not resurrect a GIF that already has a synced tombstone", () => {
    localStorage.setItem(LEGACY_FAVORITE_GIFS_KEY, JSON.stringify([gif("removed")]));
    hydrateFavoriteGifShards(SELF, [shard("other", [record("removed", false, 50)])]);

    expect(claimLegacyFavoriteGifs(SELF)).toEqual({ hadLegacy: true, changed: false });
    expect(getFavoriteGifRecords(SELF)[0].favorite).toBe(false);
  });

  it("lets a post-sync unfavorite beat a late migration that missed it on first pull", () => {
    localStorage.setItem(LEGACY_FAVORITE_GIFS_KEY, JSON.stringify([gif("removed")]));
    claimLegacyFavoriteGifs(SELF);
    expect(getFavoriteGifRecords(SELF)[0].favorite).toBe(true);

    hydrateFavoriteGifShards(SELF, [shard("other", [record("removed", false, 50)])]);
    expect(getFavoriteGifRecords(SELF)[0].favorite).toBe(false);
  });
});

describe("local favorite GIF operations", () => {
  it("stores a tombstone and reports explicit changes to the sync owner", () => {
    const changed: string[] = [];
    const unsubscribe = subscribeFavoriteGifChanges((pubkey) => changed.push(pubkey));

    toggleFavoriteGif(SELF, gif("party"));
    toggleFavoriteGif(SELF, gif("party"));

    expect(getFavoriteGifRecords(SELF)[0]).toMatchObject({
      gif: { id: "party" },
      favorite: false,
    });
    expect(changed).toEqual([SELF, SELF]);
    unsubscribe();
  });

  it("can unfavorite a legacy entry before its first relay pull finishes", () => {
    localStorage.setItem(LEGACY_FAVORITE_GIFS_KEY, JSON.stringify([gif("legacy")]));
    toggleFavoriteGif(SELF, gif("legacy"));

    expect(getFavoriteGifRecords(SELF)[0]).toMatchObject({
      gif: { id: "legacy" },
      favorite: false,
    });
    expect(claimLegacyFavoriteGifs(SELF)).toEqual({ hadLegacy: true, changed: false });
  });

  it("validates decrypted documents before hydration", () => {
    const valid = shard("device", [record("ok", true, 1)]);
    expect(parseFavoriteGifShard(valid)).toEqual(valid);
    expect(parseFavoriteGifShard({ ...valid, version: 2 })).toBeNull();
    expect(parseFavoriteGifShard({ ...valid, records: [{ nope: true }] })?.records).toEqual([]);
    const doc = { version: 2, records: [record("ok", true, 1)] };
    expect(parseFavoriteGifDoc(doc)).toEqual(doc);
    expect(parseFavoriteGifDoc({ ...doc, version: 1 })).toBeNull();
    expect(parseFavoriteGifDoc({ ...doc, records: [{ nope: true }] })?.records).toEqual([]);
  });

  it("settles after the KV stores warm rather than re-rendering forever", async () => {
    let renders = 0;
    const { unmount } = renderHook(() => {
      renders++;
      return useFavoriteGifs();
    });

    // Let the warm land and any notify cascade play out.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    const settled = renders;

    // A mounted picker doing nothing must not keep re-rendering: the warm's
    // memo drop may fire once, but a miss after it must not re-arm it.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(renders).toBe(settled);
    unmount();
  });
});

describe("favorite GIF folders", () => {
  function folderOf(id: string) {
    return getFavoriteGifRecords(SELF).find((entry) => entry.gif.id === id)?.folder;
  }

  it("files a favorite as a newer operation, which merges like any other", () => {
    hydrateFavoriteGifRecords(SELF, [[record("cat", true, 10), record("dog", true, 20)]]);
    setFavoriteGifFolder(SELF, "cat", "  Reaction   pets ");
    expect(folderOf("cat")).toBe("Reaction pets");
    expect(folderOf("dog")).toBeUndefined();

    // An older operation from another device doesn't undo the filing; a newer one does.
    hydrateFavoriteGifRecords(SELF, [[record("cat", true, 11)]]);
    expect(folderOf("cat")).toBe("Reaction pets");
    const newer = getFavoriteGifRecords(SELF).find((entry) => entry.gif.id === "cat")!.updatedAt + 1;
    hydrateFavoriteGifRecords(SELF, [[{ ...record("cat", true, newer), folder: "Elsewhere" }]]);
    expect(folderOf("cat")).toBe("Elsewhere");
  });

  it("keeps favorites from before folders unsorted, and ignores a malformed folder", () => {
    hydrateFavoriteGifRecords(SELF, [[
      record("old", true, 10),
      { ...record("odd", true, 11), folder: 42 as unknown as string },
    ]]);
    const { result } = renderHook(() => useFavoriteGifs());
    expect(result.current.favoriteList().map((entry) => entry.id)).toEqual(["odd", "old"]);
    expect(result.current.folders).toEqual([]);
    expect(result.current.favoriteList({ kind: "unsorted" }).map((entry) => entry.id)).toEqual(["odd", "old"]);
  });

  // Older builds keep record objects verbatim, so a document they republish still carries the folder.
  it("keeps the folder through document parsing", () => {
    const doc = { version: 2, records: [{ ...record("ok", true, 1), folder: "memes" }] };
    expect(parseFavoriteGifDoc(doc)).toEqual(doc);
  });

  it("lists folders and filters by them", () => {
    hydrateFavoriteGifRecords(SELF, [[
      { ...record("a", true, 10), folder: "memes" },
      { ...record("b", true, 11), folder: "Cats" },
      record("c", true, 12),
      { ...record("gone", false, 13), folder: "stale" },
    ]]);
    const { result } = renderHook(() => useFavoriteGifs());
    expect(result.current.folders).toEqual(["Cats", "memes"]);
    expect(result.current.unsortedCount).toBe(1);
    expect(result.current.favoriteList({ kind: "folder", name: "memes" }).map((entry) => entry.id)).toEqual(["a"]);
    expect(result.current.favoriteList({ kind: "unsorted" }).map((entry) => entry.id)).toEqual(["c"]);
    expect(result.current.folderOf("b")).toBe("Cats");
  });

  it("renames and deletes a folder without changing the order inside it", () => {
    hydrateFavoriteGifRecords(SELF, [[
      { ...record("x", true, 10), folder: "old" },
      { ...record("y", true, 20), folder: "old" },
      { ...record("z", true, 30), folder: "keep" },
    ]]);
    renameFavoriteGifFolder(SELF, "old", "new");
    const inNew = getFavoriteGifRecords(SELF).filter((entry) => entry.folder === "new").map((entry) => entry.gif.id);
    expect(inNew).toEqual(["y", "x"]);

    deleteFavoriteGifFolder(SELF, "new");
    const records = getFavoriteGifRecords(SELF);
    expect(records.filter((entry) => entry.favorite).map((entry) => entry.gif.id)).toEqual(["y", "x", "z"]);
    expect(records.find((entry) => entry.gif.id === "y")?.folder).toBeUndefined();
    expect(records.find((entry) => entry.gif.id === "z")?.folder).toBe("keep");
  });

  it("reports filing to the sync owner and leaves non-favorites alone", () => {
    hydrateFavoriteGifRecords(SELF, [[record("fav", true, 10), record("unfav", false, 10)]]);
    const changed: string[] = [];
    const unsubscribe = subscribeFavoriteGifChanges((pubkey) => changed.push(pubkey));
    setFavoriteGifFolder(SELF, "unfav", "x");
    setFavoriteGifFolder(SELF, "fav", "");
    expect(changed).toEqual([]);
    setFavoriteGifFolder(SELF, "fav", "x");
    expect(changed).toEqual([SELF]);
    expect(folderOf("unfav")).toBeUndefined();

    // Unfavoriting drops the filing, so re-favoriting starts unsorted.
    toggleFavoriteGif(SELF, gif("fav"));
    expect(folderOf("fav")).toBeUndefined();
    unsubscribe();
  });
});
