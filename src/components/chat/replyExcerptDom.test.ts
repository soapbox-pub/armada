// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { excerptRange, selectedExcerpt } from "@/components/chat/replyExcerptDom";

function row(id: string, html: string): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("data-event-id", id);
  el.innerHTML = `<button>Replying to someone</button><div data-reply-quotable><div><p>We ship <b>on Friday</b>,</p><p>then rest.</p></div></div>${html}`;
  document.body.append(el);
  return el;
}

function select(start: Node, startOffset: number, end: Node, endOffset: number) {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("selectedExcerpt", () => {
  const content = "We ship **on Friday**,\n\nthen rest.";

  it("reads a selection inside the message's own text", () => {
    const el = row("a", "");
    const first = el.querySelector("p")!;
    select(first.firstChild!, 3, first.querySelector("b")!.firstChild!, 6);
    expect(selectedExcerpt("a", content)).toBe("ship on Fri");
  });

  it("ignores a selection in another row, reaching outside the text, or collapsed", () => {
    const el = row("a", "");
    const text = el.querySelector("b")!.firstChild!;
    select(text, 0, text, 2);
    expect(selectedExcerpt("b", content)).toBeUndefined();
    select(el.querySelector("button")!.firstChild!, 0, text, 2);
    expect(selectedExcerpt("a", content)).toBeUndefined();
    select(text, 1, text, 1);
    expect(selectedExcerpt("a", content)).toBeUndefined();
  });
});

describe("excerptRange", () => {
  it("spans the quoted text across elements and blocks", () => {
    const el = row("a", "");
    const body = el.querySelector("[data-reply-quotable]")!;
    const range = excerptRange(body, "Friday, then")!;
    expect(range.toString()).toBe("Friday,then");
    expect(range.startContainer.textContent).toBe("on Friday");
    expect(range.startOffset).toBe(3);
    expect(range.endContainer.textContent).toBe("then rest.");
    expect(range.endOffset).toBe(4);
  });

  it("finds nothing for text the message doesn't hold", () => {
    const el = row("a", "");
    expect(excerptRange(el.querySelector("[data-reply-quotable]")!, "on Monday")).toBeUndefined();
  });
});
