// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { guardOutsidePresses } from "@/lib/swallowNextClick";

function el(html: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.innerHTML = html;
  return document.body.appendChild(wrap.firstElementChild as HTMLElement);
}

/** Presses `target` and reports whether its click got through. */
function press(target: Element): boolean {
  const onClick = vi.fn();
  target.addEventListener("click", onClick);
  target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, detail: 1 }));
  target.removeEventListener("click", onClick);
  return onClick.mock.calls.length === 1;
}

describe("guardOutsidePresses", () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    document.body.innerHTML = "";
    // A guard left armed by a failed case must not eat the next case's click.
    document.dispatchEvent(new MouseEvent("pointerdown", { button: 1 }));
  });

  it("swallows the click of a press outside an open menu", () => {
    const page = el(`<button>channel</button>`);
    el(`<div role="menu" data-state="open"><div role="menuitem">Roles</div></div>`);
    stop = guardOutsidePresses();
    expect(press(page)).toBe(false);
  });

  it("lets a press inside the menu through", () => {
    const menu = el(`<div role="menu" data-state="open"><button>Roles</button></div>`);
    stop = guardOutsidePresses();
    expect(press(menu.querySelector("button")!)).toBe(true);
  });

  it("lets a press through in a dialog opened over the menu", () => {
    el(`<div role="dialog" data-state="open"><p>profile card</p></div>`);
    el(`<div role="menu" data-state="open"><div role="menuitemcheckbox">Helpers</div></div>`);
    const review = el(`<div role="dialog" data-state="open"><button>Apply changes</button></div>`);
    stop = guardOutsidePresses();
    expect(press(review.querySelector("button")!)).toBe(true);
  });

  it("still swallows a press in the dialog the menu was opened from", () => {
    const card = el(`<div role="dialog" data-state="open"><button>Message</button></div>`);
    el(`<div role="menu" data-state="open"><div role="menuitem">Roles</div></div>`);
    stop = guardOutsidePresses();
    expect(press(card.querySelector("button")!)).toBe(false);
  });

  it("still swallows a press in a dialog holding the menu", () => {
    const dialog = el(`<div role="dialog" data-state="open"><button>Save</button><div role="menu" data-state="open"></div></div>`);
    stop = guardOutsidePresses();
    expect(press(dialog.querySelector("button")!)).toBe(false);
  });
});
