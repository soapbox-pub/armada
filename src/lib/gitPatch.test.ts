import { describe, expect, it } from "vitest";

import { parseGitPatch } from "./gitPatch";

const patch = (subject: string) => "From 1234567abcdef Mon Sep 17 00:00:00 2001\nSubject: " + subject + "\n\nBody.\n";

describe("parseGitPatch subject", () => {
  it.each([
    ["[PATCH 1/2] Fix it", { index: 1, total: 2 }],
    ["[PATCH v2 3/7] Fix it", { index: 3, total: 7 }],
    ["[RFC PATCH 2/5] Fix it", { index: 2, total: 5 }],
    ["[PATCH] Fix it", undefined],
    ["[PATCH v2] Fix it", undefined],
    ["[PATCH 1/1] Fix it", undefined],
  ])("reads %s", (subject, series) => {
    const parsed = parseGitPatch(patch(subject));
    expect(parsed.subject).toBe("Fix it");
    expect(parsed.series).toEqual(series);
  });
});
