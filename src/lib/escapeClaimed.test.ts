// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { escapeClaimedElsewhere } from "@/lib/escapeClaimed";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("escapeClaimedElsewhere", () => {
  it("is free with nothing focused or open", () => {
    expect(escapeClaimedElsewhere()).toBe(false);
  });

  it("is free in an empty composer, and claimed once it holds text", () => {
    const box = document.createElement("textarea");
    document.body.append(box);
    box.focus();
    expect(escapeClaimedElsewhere()).toBe(false);
    box.value = "draft";
    expect(escapeClaimedElsewhere()).toBe(true);
  });

  it("is claimed by an open dialog or menu", () => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    expect(escapeClaimedElsewhere()).toBe(true);
  });
});
