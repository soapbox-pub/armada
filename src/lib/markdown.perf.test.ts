import { describe, expect, it } from "vitest";

import { shapeKey } from "@/concord/lib/floodCluster";
import { cutSpoilers, parseInline, splitInlineCode, splitMarkdownBlocks, splitMarkdownLinks, withoutCode } from "@/lib/markdown";
import { EMBED_MEDIA_URL_REGEX, IMAGE_URL_REGEX } from "@/lib/mediaUrls";
import { cleanContent, mediaKind } from "@/lib/notificationPreview";

/**
 * A message is anyone's input, and each of these once took 0.3 to 10 s to read (a phone
 * takes several times that), for everyone who opened the channel. What reads one takes
 * time linear in its length, so none may come near a quarter of a second.
 */
const LENGTH = 40_000;
const fill = (part: string, ...around: [string?, string?]) => `${around[0] ?? ""}${part.repeat(LENGTH / part.length)}${around[1] ?? ""}`;
const MESSAGES = [
  // One mark after another, which open styles, links or code that nothing closes.
  fill("["), fill("[a"), fill("!["), fill("||"), fill("**"), fill("**a"), fill("__a"), fill("~~a"), fill("||a"), fill("*_~|"), fill("**__~~||"), fill("\\"), fill("_", "https://x.example/"),
  fill("||", "", fill("||", "a")), fill("**", "", fill("**", "a")), fill("*a*", "", fill(" ", "**", "**")),
  // Lines that are nearly a fence, a table, a heading or a list.
  fill("~~~\n"), fill("~~~a\n"), fill("~~~ ~~~\n"), fill("-", "|a|\n", "x"), fill(" ", "# a", "b"), fill(" ", "# ", "a\u2028b"), fill(" ", "- ", "a\rb"),
  // Links whose name is nearly a domain, and long runs of one kind.
  fill("a.", "[", "](https://x.example/)"), fill("a-", "[", "](https://x.example/)"), fill(" ", "a", "b"), fill("\n", "a", "b"), fill("a"), fill("é"), fill("https://"),
];

describe("reading a message made to be costly", () => {
  it.each([
    ["blocks", (text: string) => splitMarkdownBlocks(text)],
    ["code", (text: string) => [splitInlineCode(text), withoutCode(text)]],
    ["links", (text: string) => splitMarkdownLinks(text)],
    ["styles", (text: string) => parseInline(text)],
    ["spoilers", (text: string) => cutSpoilers([text])],
    ["media links", (text: string) => [IMAGE_URL_REGEX.test(text), EMBED_MEDIA_URL_REGEX.test(text)]],
    ["a notification", (text: string) => [cleanContent(text), mediaKind(undefined, text)]],
    ["the flood detector", (text: string) => shapeKey(text)],
  ])("takes no longer than its length for %s", (_, read) => {
    const slow = MESSAGES.flatMap((text) => {
      const start = performance.now();
      read(text);
      const ms = performance.now() - start;
      return ms < 250 ? [] : [`${JSON.stringify(text.slice(0, 24))} ${ms.toFixed(0)} ms`];
    });
    expect(slow).toEqual([]);
  });
});
