import { describe, expect, it } from "vitest";

import {
  applyColor,
  colorChoices,
  colorCommand,
  colorCommandToMarkup,
  colorHex,
  colorWord,
  extractTextSpans,
  readTextSpans,
  restoreTextSpans,
  textSpanTags,
  timeFallback,
  timeTokens,
  trimTextSpans,
  withTextSpanTags,
  type TextSpan,
} from "./spans";

const rainbow = (from: number, to: number): TextSpan => ({ kind: "color", from, to, effect: "rainbow", colors: [] });
const solid = (from: number, to: number, hex: string): TextSpan => ({ kind: "color", from, to, effect: "solid", colors: [hex] });

/** The text each span covers, for reading expectations at a glance. */
const covered = (plain: string, spans: TextSpan[]) => spans.map((s) => [...plain].slice(s.from, s.to).join(""));

describe("extracting markup", () => {
  const cases: Array<[string, string, TextSpan[]]> = [
    ["I <rainbow>love</rainbow> it", "I love it", [rainbow(2, 6)]],
    ["<gradient #FD9855 #d161a2 navy>so pretty</gradient>", "so pretty", [{ kind: "color", from: 0, to: 9, effect: "gradient", colors: ["#fd9855", "#d161a2", "#000080"] }]],
    ["<color pink>right?</color>", "right?", [solid(0, 6, "#ffc0cb")]],
    ["<colour=#abc>x</colour>", "x", [solid(0, 1, "#aabbcc")]],
    ['<color "red">x</color>', "x", [solid(0, 1, "#ff0000")]],
    ["<COLOR Red>loud</Color>", "loud", [solid(0, 4, "#ff0000")]],
    ['<font color="#f00">hi</font>', "hi", [solid(0, 2, "#ff0000")]],
    [`<font data-mx-color='#00ff00' color="#f00">yo</font>`, "yo", [solid(0, 2, "#00ff00")]],
    ["<font color=teal>z</font>", "z", [solid(0, 1, "#008080")]],
    ["<color red>a <color blue>b</color> c</color>", "a b c", [solid(0, 5, "#ff0000"), solid(2, 3, "#0000ff")]],
    ["<color red>a</colour>", "a", [solid(0, 1, "#ff0000")]],
  ];
  for (const [input, plain, spans] of cases) {
    it(JSON.stringify(input), () => expect(extractTextSpans(input)).toEqual({ plain, spans }));
  }

  it("leaves what isn't a colour, or has no partner, as typed", () => {
    for (const input of [
      "1 < 2 and <rainbow>open",
      "stray </rainbow> close",
      "<color nope>x</color>",
      "<color constructor>x</color>",
      "<gradient red>x</gradient>",
      "<gradient a b c d e f g>x</gradient>",
      "<rainbows>x</rainbows>",
      "<rainbow\n>x</rainbow>",
      "<font face=x>x</font>",
      "<rainbow red>x</rainbow>",
    ]) {
      expect(extractTextSpans(input)).toEqual({ plain: input, spans: [] });
    }
  });

  it("never empties a message with its own markup", () => {
    expect(extractTextSpans("<rainbow> </rainbow>")).toEqual({ plain: "<rainbow> </rainbow>", spans: [] });
    expect(extractTextSpans("<rainbow></rainbow> <color red>x</color>")).toEqual({ plain: " x", spans: [solid(1, 2, "#ff0000")] });
  });

  it("keeps code's markup", () => {
    const { plain, spans } = extractTextSpans("`<rainbow>x</rainbow>` and\n```\n<color red>y</color>\n```\n<rainbow>z</rainbow>");
    expect(plain).toBe("`<rainbow>x</rainbow>` and\n```\n<color red>y</color>\n```\nz");
    expect(covered(plain, spans)).toEqual(["z"]);
    expect(covered(...Object.values(extractTextSpans("<rainbow>a `b` c</rainbow>")) as [string, TextSpan[]])).toEqual(["a `b` c"]);
  });

  it("counts code points, not UTF-16 units", () => {
    const { plain, spans } = extractTextSpans("héllo 🌈 <rainbow>wörld 🎉</rainbow>!");
    expect(spans).toEqual([rainbow(8, 15)]);
    expect(covered(plain, spans)).toEqual(["wörld 🎉"]);
  });

  it("turns times into their UTC text, with colour around and beside them", () => {
    const { plain, spans } = extractTextSpans("<rainbow>Party</rainbow> at <t:1618953600:F>, <color pink>be there</color> <t:-1>!");
    expect(plain).toBe("Party at 2021-04-20 21:20 UTC, be there 1969-12-31 23:59:59 UTC!");
    expect(covered(plain, spans)).toEqual(["Party", "be there", "2021-04-20 21:20 UTC", "1969-12-31 23:59:59 UTC"]);
    expect(spans.filter((s) => s.kind === "time").map((s) => s.kind === "time" && s.style)).toEqual(["F", "f"]);
    const around = extractTextSpans("<color teal>doors <t:1618953600:t></color>");
    expect(covered(around.plain, around.spans)).toEqual(["doors 2021-04-20 21:20 UTC", "2021-04-20 21:20 UTC"]);
  });

  it("reads no time a colour tag splits, or out of range, or in code", () => {
    expect(extractTextSpans("<t:16<color red>18953600</color>:F>").plain).toBe("<t:1618953600:F>");
    expect(extractTextSpans("`<t:5:R>` <t:253402300800:D> <t:9:x>").spans).toEqual([]);
  });

  it("round-trips through the editor", () => {
    for (const input of [
      "I <rainbow>love</rainbow> it",
      "<color red>a <color blue>b</color> c</color> and <gradient pink navy>more</gradient>",
      "go <t:1618953630:R> <rainbow>now</rainbow>",
      "<color teal>doors <t:1618953600:t></color>",
    ]) {
      const first = extractTextSpans(input);
      expect(extractTextSpans(restoreTextSpans(first.plain, first.spans))).toEqual(first);
    }
  });

  it("trims with the spans", () => {
    const { plain, spans } = trimTextSpans(extractTextSpans("<rainbow></rainbow>  <color red>x</color> "));
    expect([plain, covered(plain, spans)]).toEqual(["x", ["x"]]);
  });
});

describe("the wire", () => {
  const read = (tags: string[][], content = "0123456789") => readTextSpans(tags, content);

  it("round-trips what a send writes", () => {
    const { plain, spans } = extractTextSpans("go <t:1618953630:R> <gradient red blue>now</gradient>");
    const tags = textSpanTags(spans);
    expect(plain).toBe("go 2021-04-20 21:20:30 UTC now");
    expect(tags).toEqual([
      ["color", "27", "30", "gradient", "#ff0000", "#0000ff"],
      ["time", "3", "26", "1618953630", "R"],
    ]);
    expect(read(tags, plain)).toEqual(spans);
  });

  it("ignores a tag it doesn't fully understand", () => {
    for (const tag of [
      ["color", "0", "11", "rainbow"],
      ["color", "3", "3", "rainbow"],
      ["color", "-1", "2", "rainbow"],
      ["color", "0", "2", "rainbow", "#ffffff"],
      ["color", "0", "2", "solid", "red"],
      ["color", "0", "2", "solid", "#FFFFFF"],
      ["color", "0", "2", "solid", "#ffffff", "bg:#000000"],
      ["color", "0", "2", "gradient", "#ffffff"],
      ["color", "0", "2", "sparkle"],
      ["color", "0", "2"],
    ]) {
      expect(read([tag]), JSON.stringify(tag)).toEqual([]);
    }
    expect(read([["color", "0", "2", "gradient", "#112233", "#445566"]])).toHaveLength(1);
  });

  it("takes a time only over its own UTC text", () => {
    const content = "meet 2021-04-20 21:20:30 UTC ok";
    expect(read([["time", "5", "28", "1618953630", "R"]], content)).toHaveLength(1);
    expect(read([["time", "5", "28", "1618953631", "R"]], content)).toEqual([]);
    expect(read([["time", "0", "4", "1618953630", "R"]], content)).toEqual([]);
    expect(read([["time", "5", "28", "1618953630", "Q"]], content)).toEqual([]);
    expect(read([["time", "5", "28", "1618953630", "R", "x"]], content)).toEqual([]);
    expect(read([["time", "5", "28", "1618953630", "R"], ["time", "5", "28", "1618953630", "F"]], content)).toHaveLength(1);
  });

  it("replaces an edit's spans", () => {
    expect(withTextSpanTags([["e", "x"], ["color", "0", "1", "rainbow"], ["time", "0", "1", "0", "f"]], [["color", "0", "2", "rainbow"]]))
      .toEqual([["e", "x"], ["color", "0", "2", "rainbow"]]);
  });
});

describe("times", () => {
  it("fall back to fixed UTC across the whole range", () => {
    expect(timeFallback(0)).toBe("1970-01-01 00:00 UTC");
    expect(timeFallback(1_709_208_000)).toBe("2024-02-29 12:00 UTC");
    expect(timeFallback(-1)).toBe("1969-12-31 23:59:59 UTC");
    expect(timeFallback(253_402_300_799)).toBe("9999-12-31 23:59:59 UTC");
    expect(timeFallback(-62_167_219_200)).toBe("0000-01-01 00:00 UTC");
    expect(timeFallback(253_402_300_800)).toBeUndefined();
    expect(timeFallback(-62_167_219_201)).toBeUndefined();
  });

  it("are read in Discord's forms", () => {
    expect(timeTokens("<t:1618953630:R> <t:0> <t:12:Rx> <t:abc:R>").map((t) => [t.unix, t.style])).toEqual([[1_618_953_630, "R"], [0, "f"]]);
  });
});

describe("colours and commands", () => {
  it("name CSS colours and hex", () => {
    expect(colorHex("RebeccaPurple")).toBe("#663399");
    expect(colorHex("#ABC")).toBe("#aabbcc");
    expect(colorHex("#abcd")).toBeUndefined();
    expect(colorHex("toString")).toBeUndefined();
  });

  it("spell colour as the reader does", () => {
    expect([colorWord("en-US"), colorWord("en"), colorWord("en-GB"), colorWord("en_AU"), colorWord("fr-FR")]).toEqual(["color", "color", "colour", "colour", "color"]);
  });

  it("rewrite commands as markup", () => {
    expect(colorCommandToMarkup("/rainbow hi there")).toBe("<rainbow>hi there</rainbow>");
    expect(colorCommandToMarkup("/gradient pink #fff hi")).toBe("<gradient #ffc0cb #ffffff>hi</gradient>");
    expect(colorCommandToMarkup("/colour red two\nlines")).toBe("<color #ff0000>two\nlines</color>");
    expect(colorCommandToMarkup("/rainbow ```\ncode\n```")).toBe("<rainbow>\n```\ncode\n```\n</rainbow>");
    expect(colorCommand("/color nope x")).toEqual({ name: "color", error: "needsOne" });
    expect(colorCommand("/gradient red x")).toEqual({ name: "gradient", error: "needsTwo" });
    expect(colorCommand("/rainbow   ")).toEqual({ name: "rainbow", error: "needsText" });
    expect(colorCommand("/rainbows x")).toBeUndefined();
  });

  it("suggest names by what's typed", () => {
    expect(colorChoices("")).toHaveLength(12);
    expect(colorChoices("re")[0].value).toBe("red");
    expect(colorChoices("#abc")).toEqual([{ value: "#abc", hex: "#aabbcc" }]);
  });
});

describe("applyColor", () => {
  const sel = (r: { text: string; start: number; end: number }) => r.text.slice(r.start, r.end);

  it("wraps the selection, trimmed, and keeps it selected", () => {
    const r = applyColor("we ship friday now", 7, 15, { effect: "solid", color: "red" }, "color");
    expect(r.text).toBe("we ship <color red>friday</color> now");
    expect(sel(r)).toBe("friday");
    expect(extractTextSpans(r.text).spans).toEqual([{ kind: "color", from: 8, to: 14, effect: "solid", colors: ["#ff0000"] }]);
  });

  it("writes each effect as markup a send reads", () => {
    expect(applyColor("hi", 0, 2, { effect: "rainbow" }).text).toBe("<rainbow>hi</rainbow>");
    expect(applyColor("hi", 0, 2, { effect: "gradient", colors: ["pink", "#60a5fa"] }).text).toBe("<gradient pink #60a5fa>hi</gradient>");
    expect(applyColor("hi", 0, 2, { effect: "solid", color: "red" }, "colour").text).toBe("<colour red>hi</colour>");
  });

  it("replaces a pair hugging the selection rather than nesting", () => {
    const first = applyColor("a hi b", 2, 4, { effect: "solid", color: "red" }, "color");
    const second = applyColor(first.text, first.start, first.end, { effect: "rainbow" });
    expect(second.text).toBe("a <rainbow>hi</rainbow> b");
    expect(sel(second)).toBe("hi");
  });

  it("removes a hugging pair with null, and leaves other text alone", () => {
    const r = applyColor("a <color red>hi</color> b", 13, 15, null);
    expect(r.text).toBe("a hi b");
    expect(sel(r)).toBe("hi");
    expect(applyColor("a hi b", 2, 4, null).text).toBe("a hi b");
  });
});
