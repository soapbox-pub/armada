import { describe, expect, it } from "vitest";

import { CHAT_RESERVE, DOCKED_FLOOR, DOCKED_MIN, dockedHeightFor } from "./callStageLayout";

describe("dockedHeightFor", () => {
  it("keeps a preference that fits the column", () => {
    expect(dockedHeightFor(400, 1000, 850)).toBe(400);
  });

  it("leaves the chat its reserve when the preference is taller than the column allows", () => {
    expect(dockedHeightFor(800, 900, 765)).toBe(900 - CHAT_RESERVE);
  });

  it("grows back to the preference when the column grows again", () => {
    const pref = 700;
    expect(dockedHeightFor(pref, 800, 680)).toBe(800 - CHAT_RESERVE);
    expect(dockedHeightFor(pref, 1200, 1020)).toBe(pref);
  });

  it("never draws below the minimum while the column has room for it", () => {
    expect(dockedHeightFor(100, 1000, 850)).toBe(DOCKED_MIN);
  });

  it("lets the chat reserve win in a column shorter than the minimum plus reserve", () => {
    expect(dockedHeightFor(400, 500, 425)).toBe(500 - CHAT_RESERVE);
  });

  it("stops at the floor in a very short column", () => {
    expect(dockedHeightFor(400, 300, 255)).toBe(DOCKED_FLOOR);
  });

  it("uses the fallback ceiling until the column is measured", () => {
    expect(dockedHeightFor(900, 0, 680)).toBe(680);
    expect(dockedHeightFor(400, 0, 680)).toBe(400);
  });
});
