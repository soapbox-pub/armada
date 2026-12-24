import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NostrEvent } from "@nostrify/nostrify";

/**
 * A spoilered image is reachable only through its cover: the image button
 * underneath is out of the tab order and inert until revealed, and the
 * sender's description of what it hides is not exposed while it is covered.
 */

vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useApps", () => ({
  useApps: () => ({ activeApp: null, launchApp: () => {} }),
}));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey?: string) => (pubkey ?? "").slice(0, 8),
  useScopedIdentity: (pubkey?: string) => ({ displayName: (pubkey ?? "").slice(0, 8) }),
}));
vi.mock("@/hooks/useMentionNameMap", () => ({
  useMentionNameMap: () => ({ byName: new Map(), regex: null }),
}));
vi.mock("@/hooks/useCustomEmojis", () => ({
  useCustomEmojis: () => ({ emojis: [], isLoading: false }),
}));

import { ChatContent } from "@/components/chat/ChatContent";
import { SPOILER_MEDIA_CLASS } from "@/components/chat/MediaSpoiler";

// jsdom has none, and an uncovered video asks for one.
vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

afterEach(cleanup);

const covers = () => screen.queryAllByRole("button", { name: "Reveal spoiler" });

function renderText(content: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ChatContent event={message(content, [])} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function message(content: string, tags: string[][]): NostrEvent {
  return {
    id: "5".repeat(64),
    pubkey: "a".repeat(64),
    created_at: 1700000000,
    kind: 9,
    tags,
    content,
    sig: "0".repeat(128),
  };
}

const IMAGE = "https://blossom.example.com/cat.jpg";

describe("ChatContent spoilered image", () => {
  function renderSpoileredImage() {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChatContent
            event={message(IMAGE, [["imeta", `url ${IMAGE}`, "m image/jpeg", "alt the ending", "content-warning spoiler"]])}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("keeps the image behind its cover until revealed", () => {
    const { container } = renderSpoileredImage();
    const cover = screen.getByRole("button", { name: "Reveal spoiler" });
    const imageButton = cover.closest("button")!;
    expect(imageButton.tabIndex).toBe(-1);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("title")).toBeNull();
    expect(container.textContent).not.toContain("the ending");

    fireEvent.click(cover);
    expect(screen.queryByRole("button", { name: "Reveal spoiler" })).toBeNull();
    expect(imageButton.tabIndex).toBe(0);
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("the ending");
  });

  // Remove blur (`data-reduce-blur`, which the OS's reduced motion turns on)
  // strips every backdrop-filter, so the cover can't be what hides the image.
  it("blurs the image itself rather than the cover's backdrop, until revealed", () => {
    const { container } = renderSpoileredImage();
    const cover = screen.getByRole("button", { name: "Reveal spoiler" });
    const blur = SPOILER_MEDIA_CLASS.split(" ");
    expect(cover.className).not.toMatch(/backdrop-/);
    expect(container.querySelector("img")).toHaveClass(...blur);

    fireEvent.click(cover);
    for (const c of blur) expect(container.querySelector("img")).not.toHaveClass(c);
  });
});

describe("ChatContent text spoiler", () => {
  it("ends a spoilered link at the closing bars", () => {
    renderText("see ||https://example.com/page|| and ||more||");
    const spoilers = screen.getAllByRole("button", { name: "Reveal spoiler" });
    expect(spoilers.map((s) => s.textContent)).toEqual(["https://example.com/page", "more"]);
    expect(spoilers[0].querySelector("a")?.getAttribute("href")).toBe("https://example.com/page");
  });

  it("covers one after a style that a picture is in", () => {
    renderText("**a https://x.example/cat.png b** ||**secret** secret|| c");
    expect(covers().map((s) => s.textContent)).toEqual(["secret secret"]);
  });

  it("reveals on the first click instead of following a link inside", () => {
    renderText("||https://example.com/page||");
    const link = screen.getByRole("link");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    fireEvent(link, click);
    expect(click.defaultPrevented).toBe(true);
    expect(screen.queryByRole("button", { name: "Reveal spoiler" })).toBeNull();

    const again = new MouseEvent("click", { bubbles: true, cancelable: true });
    fireEvent(link, again);
    expect(again.defaultPrevented).toBe(false);
  });
});

describe("ChatContent spoiler around more than text", () => {
  it.each([
    ["a picture", "a ||https://x.example/secret.png|| z"],
    ["pictures", "||https://x.example/secret.png https://x.example/secret2.png|| z"],
    ["a video", "||https://x.example/secret.mp4|| z"],
    ["a link's card", "||https://x.example/secret\n|| z"],
    ["a card and a link with a name", "||secret https://x.example/a [secret](https://x.example/e)|| z"],
    ["a list", "||\n- secret\n  - secret\n||\nz"],
    ["a quote", "||\n> secret\n||\nz"],
    ["code", "||```js\nsecret()\n```|| z"],
    ["a heading", "||\n# secret\nsecret\n||\nz"],
    ["a table", "||\n| secret | b |\n|---|---|\n| secret | 2 |\n||\nz"],
    ["a list in a quote", "> ||\n> - secret\n> ||\nz"],
    ["code, with a mark after it that pairs with the one that closes it", "||```js\nsecret()\n```|| a || z"],
    ["a picture in a quote", "> ||https://x.example/secret.png||\nz"],
    ["a picture in a list", "- ||https://x.example/secret.png||\n- z"],
    ["a picture in a table", "| a | z |\n|---|---|\n| \\|\\|https://x.example/secret.png\\|\\| | b |"],
  ])("keeps %s out of the page until a click", (_, content) => {
    const { container } = renderText(content);
    expect(container.innerHTML).not.toContain("secret");
    expect(container.textContent).toContain("z");
    expect(container.textContent).not.toContain("||");

    fireEvent.click(covers()[0]);
    expect(container.innerHTML).toContain("secret");
    expect(covers()).toEqual([]);
  });

  it("uncovers all of one that opens in one block and closes in another", () => {
    const { container } = renderText("a ||one\n- two\n- three|| four\n- five");
    expect(covers().map((cover) => cover.textContent)).toEqual(["one", "two", "three"]);
    expect(container.textContent).not.toContain("||");

    fireEvent.click(covers()[1]);
    expect(covers()).toEqual([]);
    expect(container.textContent).toContain("three four");
  });

  it("uncovers one at a time", () => {
    renderText("||https://x.example/a.png|| and ||more||");
    expect(covers()).toHaveLength(2);
    fireEvent.click(covers()[0]);
    expect(covers().map((cover) => cover.textContent)).toEqual(["more"]);
  });

  // Discord pairs the marks in order, and each of these hides more there than its texts do alone.
  it.each([
    ["||secret\n- secret|| a || z", " z"],
    ["||secret\n- secret|| ||secret\n- secret|| z", "  z"],
    ["||secret\n> secret|| a\n> - b|| z", " z"],
    ["a || secret\n- secret ||b|| z", "a  z"],
  ])("hides all that may be meant to be hidden in %s", (content, text) => {
    const shown = renderText(content).container.cloneNode(true) as HTMLElement;
    for (const cover of shown.querySelectorAll('[aria-label="Reveal spoiler"]')) cover.remove();
    expect(shown.textContent).toBe(text);
  });

  it.each([
    ["one alone", "- a || b\n- c", "a || bc"],
    ["one after a spoiler", "||a||\n- b || c", "ab || c"],
    ["one beside a spoiler", "*a ||b* ||c||", "a ||b c"],
    ["two with nothing between", "> a ||\n\n||", "a ||||"],
    ["one in a list and one after it", "- a || b\n\nc || d", "a || bc || d"],
    ["one in a quote and one in the answer", "> if (a || b)\nor c || d", "if (a || b)or c || d"],
  ])("leaves %s as text", (_, content, text) => {
    const { container } = renderText(content);
    expect(container.textContent).toBe(text);
  });

  it("covers its picture in the lightbox that another opens", () => {
    renderText("https://x.example/a.png b ||https://x.example/secret.png||");
    fireEvent.click(document.querySelector("img")!);
    const lightbox = within(screen.getByRole("dialog"));
    fireEvent.click(lightbox.getByRole("button", { name: "Next" }));
    expect(lightbox.getByRole("button", { name: "Reveal spoiler" })).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("secret");
  });

  it("asks for no second click where the picture is a spoiler of its own too", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChatContent event={message(`||${IMAGE}||`, [["imeta", `url ${IMAGE}`, "m image/jpeg", "content-warning spoiler"]])} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(covers()[0]);
    expect(container.querySelector("img")).not.toHaveClass(...SPOILER_MEDIA_CLASS.split(" "));
    expect(covers()).toEqual([]);
  });
});
