import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NostrEvent } from "@nostrify/nostrify";

/**
 * Vector's coloured text and shared times, through the real tokenizer and markdown: glyphs
 * between a span's edges take its colours, what keeps its own look stays unpainted, and a
 * time reads in the reader's locale in place of its fixed UTC text.
 */

vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useApps", () => ({ useApps: () => ({ activeApp: null, launchApp: () => {} }) }));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey?: string) => (pubkey ?? "").slice(0, 8),
  useScopedIdentity: (pubkey?: string) => ({ displayName: (pubkey ?? "").slice(0, 8) }),
}));
vi.mock("@/hooks/useMentionNameMap", () => ({ useMentionNameMap: () => ({ byName: new Map(), regex: null }) }));
vi.mock("@/components/chat/ProfilePreviewCard", () => ({ ProfilePreviewCard: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [], isLoading: false }) }));

import { ChatContent } from "@/components/chat/ChatContent";
import { extractTextSpans, textSpanTags } from "@/lib/textSpans/spans";

afterEach(cleanup);

function sent(markup: string, id = "5"): NostrEvent {
  const { plain, spans } = extractTextSpans(markup);
  return { id: id.repeat(64), pubkey: "a".repeat(64), created_at: 1700000000, kind: 9, tags: textSpanTags(spans), content: plain, sig: "0".repeat(128) };
}

function show(event: NostrEvent) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ChatContent event={event} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const painted = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("span[style]")].filter((s) => s.style.color);

describe("coloured text", () => {
  it("paints each glyph of a rainbow, and reads as the plain text", () => {
    const { container } = show(sent("I <rainbow>love</rainbow> it"));
    expect(container.textContent).toBe("I love it");
    const runs = painted(container);
    expect(runs.map((r) => r.textContent).join("")).toBe("love");
    expect(new Set(runs.map((r) => r.style.color)).size).toBe(4);
  });

  it("flows one gradient through bold, and leaves a link and code unpainted", () => {
    const { container } = show(sent("<gradient red blue>so **very** pretty `code` https://example.com/x yes</gradient>", "6"));
    const text = painted(container).map((r) => r.textContent).join("");
    expect(text).toContain("very");
    expect(text).not.toContain("code");
    expect(text).not.toContain("example.com");
    expect(container.querySelector("strong span[style]")).not.toBeNull();
  });

  it("leaves a spoiler's text its own look", () => {
    const { container } = show(sent("<color pink>see ||secret|| now</color>", "7"));
    expect(painted(container).map((r) => r.textContent).join("")).not.toContain("secret");
    expect(painted(container).map((r) => r.textContent).join("")).toContain("now");
  });

  it("ends a colour in a covered spoiler, whose words aren't in the page", () => {
    const { container } = show(sent("<color pink>see ||https://example.com/i.png secret</color> more|| now", "d"));
    expect(container.textContent).not.toContain("secret");
    expect(painted(container).map((r) => r.textContent).join("")).toBe("see");
  });

  it("ignores a span that names other text", () => {
    const event = sent("<rainbow>hi</rainbow>", "8");
    const { container } = show({ ...event, tags: [["color", "0", "99", "rainbow"]] });
    expect(painted(container)).toEqual([]);
    expect(container.textContent).toBe("hi");
  });
});

describe("shared times", () => {
  it("show in the reader's locale in place of the fixed UTC text", () => {
    const { container } = show(sent("Party at <t:1618953600:D>!", "9"));
    const chip = container.querySelector("time");
    expect(chip?.getAttribute("datetime")).toBe("2021-04-20T21:20:00.000Z");
    expect(container.textContent).not.toContain("UTC");
  });

  it("read a code a sender's client left in the text", () => {
    const event = { ...sent("plain", "a"), content: "at <t:1618953600:D> ok", tags: [] };
    const { container } = show(event);
    expect(container.querySelector("time")).not.toBeNull();
    expect(container.textContent).not.toContain("<t:");
  });
});

// Edge marks ride the text through the tokenizer and markdown, so wherever a span starts or
// ends, the message must parse exactly as it does uncoloured: only the colour may differ.
describe("marks never change how a message parses", () => {
  const messages = [
    "**bold** and *it* and __under__ ~~gone~~ ||secret|| done",
    "# Heading\n> quote line\n- item one\n1. first\n-# small print",
    "see https://example.com/a_(b) and <https://x.io> then www.test.org ok",
    "**https://example.com/a** and _see https://example.com/b_ then ~~https://example.com/c~~ ok",
    "hi nostr:npub1sg6plzptd64u62a878hep2kev88swjh3tw00gjsfl8f237lmu63q0uf63m and #tag :wave: \\*not\\*",
    "`inline *code*` then\n```js\nconst a = 1;\n```\nafter",
    "| a | b |\n|---|---|\n| 1 | 2 |\n\n---\nend",
    "[label](https://example.com) ![img](https://example.com/i.png) tail",
    "emoji 👍🏽 and 🏳️‍🌈 mixed with **bold👀** text",
    "see ||https://example.com/i.png under|| and ||- one\n- two|| end",
  ];
  const unwrap = (root: HTMLElement) => {
    for (const s of [...root.querySelectorAll("span[style]")]) s.replaceWith(...s.childNodes);
    root.normalize();
    return root.innerHTML;
  };
  for (const content of messages) {
    it(JSON.stringify(content.slice(0, 40)), () => {
      const base = { id: "b".repeat(64), pubkey: "a".repeat(64), created_at: 1700000000, kind: 9, content, sig: "0".repeat(128) };
      const plain = show({ ...base, tags: [] });
      const want = plain.container.innerHTML;
      plain.unmount();
      const n = [...content].length;
      const step = Math.max(1, Math.floor(n / 9));
      for (let from = 0; from < n; from += step) {
        for (let to = from + 1; to <= n; to += step) {
          const { container, unmount } = show({ ...base, id: `${from}`.padStart(32, "c") + `${to}`.padStart(32, "d"), tags: [["color", String(from), String(to), "rainbow"]] });
          expect(unwrap(container), `span ${from}..${to}`).toBe(want);
          unmount();
        }
      }
      // Edges step aside rather than give up: colouring the whole message paints its prose.
      const whole = show({ ...base, id: "f".repeat(64), tags: [["color", "0", String(n), "rainbow"]] });
      expect(painted(whole.container).length).toBeGreaterThan(0);
      expect(unwrap(whole.container)).toBe(want);
    });
  }
});

describe("untrusted text", () => {
  it("can't hide its own words with edge marks of its own", () => {
    const event = { ...sent("plain", "e"), tags: [], content: "see <t:0> then \u{F0200}hidden words\u{F0300} and \u{F0000}more" };
    const { container } = show(event);
    expect(container.textContent).toContain("hidden words");
    expect(container.textContent).toContain("more");
  });

  it("chips at most 64 raw time codes however markdown splits them", () => {
    const content = Array.from({ length: 200 }, (_, i) => `**<t:${i}:R>**`).join(" ");
    const { container } = show({ ...sent("plain", "e"), tags: [], content });
    expect(container.querySelectorAll("time").length).toBeLessThanOrEqual(64);
  });
});
