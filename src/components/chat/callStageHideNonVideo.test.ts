import { describe, expect, it } from "vitest";

import { filterNonVideoTiles } from "./callStageLayout";

const tile = (key: string, video: boolean, self = false, ownShare = false) => ({ key, video, self, ownShare });

describe("filterNonVideoTiles", () => {
  const room = [tile("me:cam", true, true), tile("a:cam", true), tile("b:avatar", false), tile("c:avatar", false)];

  it("keeps everyone while the toggle is off", () => {
    const { tiles, canHide } = filterNonVideoTiles(room, false);
    expect(tiles).toHaveLength(4);
    expect(canHide).toBe(true);
  });

  it("drops tiles without video once the toggle is on", () => {
    expect(filterNonVideoTiles(room, true).tiles.map((t) => t.key)).toEqual(["me:cam", "a:cam"]);
  });

  it("does nothing when only our own tile has video", () => {
    const onlyUs = [tile("me:cam", true, true), tile("a:avatar", false)];
    const { tiles, canHide } = filterNonVideoTiles(onlyUs, true);
    expect(canHide).toBe(false);
    expect(tiles).toHaveLength(2);
  });

  it("does nothing when our own screen share is the only video", () => {
    const sharing = [tile("me:screen", true, false, true), tile("a:avatar", false), tile("b:avatar", false)];
    const { tiles, canHide } = filterNonVideoTiles(sharing, true);
    expect(canHide).toBe(false);
    expect(tiles).toHaveLength(3);
  });

  it("keeps our own screen share beside someone else's video", () => {
    const sharing = [tile("me:screen", true, false, true), tile("a:cam", true), tile("b:avatar", false)];
    expect(filterNonVideoTiles(sharing, true).tiles.map((t) => t.key)).toEqual(["me:screen", "a:cam"]);
  });

  it("does nothing when everyone has video", () => {
    const all = [tile("me:cam", true, true), tile("a:cam", true)];
    const { tiles, canHide } = filterNonVideoTiles(all, true);
    expect(canHide).toBe(false);
    expect(tiles).toHaveLength(2);
  });

  it("does nothing in a room with no video at all", () => {
    expect(filterNonVideoTiles([tile("a:avatar", false), tile("b:avatar", false)], true).canHide).toBe(false);
  });

  it("keeps a lone share when its owner is the only video", () => {
    const withShare = [tile("a:screen", true), tile("b:avatar", false)];
    expect(filterNonVideoTiles(withShare, true).tiles.map((t) => t.key)).toEqual(["a:screen"]);
  });
});
