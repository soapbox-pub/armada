import { describe, expect, it } from "vitest";

import {
  APP_CONTENT_MIN,
  APP_STAGE_CHROME,
  CHAT_RESERVE,
  DOCKED_FLOOR,
  DOCKED_MIN,
  appStageMaxFor,
  dockedHeightFor,
} from "./callStageLayout";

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

describe("dockedHeightFor with an open app stage", () => {
  it("leaves the app stage's height out of the ceiling", () => {
    expect(dockedHeightFor(800, 900, 765, 100)).toBe(900 - CHAT_RESERVE - 100);
  });

  it("keeps a preference that still fits beside the app stage", () => {
    expect(dockedHeightFor(300, 1000, 850, 200)).toBe(300);
  });

  it("stops at the floor when the app stage takes the whole budget", () => {
    expect(dockedHeightFor(400, 700, 595, 500)).toBe(DOCKED_FLOOR);
  });
});

describe("appStageMaxFor", () => {
  it("has no cap until the column is measured", () => {
    expect(appStageMaxFor(0, false)).toBeNull();
  });

  it("leaves the chat its reserve and the stage header its room", () => {
    expect(appStageMaxFor(900, false)).toBe(900 - CHAT_RESERVE - APP_STAGE_CHROME);
  });

  it("keeps the docked call stage its floor when both are open", () => {
    expect(appStageMaxFor(900, true)).toBe(900 - CHAT_RESERVE - APP_STAGE_CHROME - DOCKED_FLOOR);
  });

  it("never draws less than the minimum content in a short column", () => {
    expect(appStageMaxFor(400, true)).toBe(APP_CONTENT_MIN);
  });
});
