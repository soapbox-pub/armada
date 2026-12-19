import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useMentionLabels", () => ({
  useMentionLabels: () => () => "@Alice",
}));

import { RichTextarea } from "@/components/chat/RichTextarea";
import { useRichText } from "@/components/chat/useRichText";

const ref = `nostr:${nip19.npubEncode("a".repeat(64))}`;

function Field({ initial, onValue, textEffects = false }: { initial: string; onValue: (v: string) => void; textEffects?: boolean }) {
  const [value, setValue] = useState(initial);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const rich = useRichText({
    value,
    onValueChange: (v) => {
      setValue(v);
      onValue(v);
    },
    textareaRef,
  });
  return (
    <div className="relative">
      <RichTextarea rich={rich} aria-label="field" textEffects={textEffects} />
    </div>
  );
}

afterEach(cleanup);

describe("RichTextarea", () => {
  it("shows a mention by name and keeps the canonical text", () => {
    const onValue = vi.fn();
    render(<Field initial={`hi ${ref} `} onValue={onValue} />);
    const field = screen.getByLabelText("field") as HTMLTextAreaElement;
    expect(field.value).toBe("hi @Alice ");

    fireEvent.change(field, { target: { value: "hi @Alice there", selectionStart: 15, selectionEnd: 15 } });
    expect(onValue).toHaveBeenLastCalledWith(`hi ${ref} there`);
    expect(field.value).toBe("hi @Alice there");
  });

  it("formats the selection on Ctrl+B", () => {
    const onValue = vi.fn();
    render(<Field initial="say hi" onValue={onValue} />);
    const field = screen.getByLabelText("field") as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(4, 6);
    fireEvent.keyDown(field, { key: "b", ctrlKey: true });
    expect(onValue).toHaveBeenLastCalledWith("say **hi**");
    expect(field.value).toBe("say **hi**");
  });

  it("colours the selection from the toolbar's panel, and takes it off again", async () => {
    const frame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))));
    const onValue = vi.fn();
    render(<Field initial="say hi" onValue={onValue} textEffects />);
    const field = screen.getByLabelText("field") as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(4, 6);
    fireEvent.select(field);
    await frame();

    fireEvent.pointerDown(screen.getByRole("button", { name: /^colou?r$/i }));
    await frame();
    fireEvent.pointerDown(screen.getByRole("button", { name: "red" }));
    expect(onValue).toHaveBeenLastCalledWith(expect.stringMatching(/^say <colou?r red>hi<\/colou?r>$/));
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe("hi");
    expect(document.activeElement).toBe(field);

    fireEvent.select(field);
    await frame();
    fireEvent.pointerDown(screen.getByRole("button", { name: /^remove colou?r$/i }));
    expect(onValue).toHaveBeenLastCalledWith("say hi");
  });

  it("offers no colour where the composer can't send it", async () => {
    render(<Field initial="say hi" onValue={() => {}} />);
    const field = screen.getByLabelText("field") as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(4, 6);
    fireEvent.select(field);
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))));
    expect(screen.getByRole("toolbar")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^colou?r$/i })).toBeNull();
  });

  it("lays the text out unsplit in the overlay", () => {
    const { container } = render(<Field initial="a **b**" onValue={() => {}} />);
    const inner = container.querySelector(".rt-overlay")!.firstElementChild!;
    expect(inner.firstChild).toBeInstanceOf(Text);
    expect(inner.firstChild!.textContent).toBe("a **b**\u200b");
  });
});

/** A fixed-pitch layout: 10px per character, 8 characters to a 20px line; a drawn piece's text sits where the piece is. */
function fixedPitchRects(this: Range): DOMRectList {
  const piece = this.startContainer.parentElement?.closest<HTMLElement>(".rt-piece");
  if (piece) {
    const x = parseFloat(piece.style.left) + this.startOffset * 10;
    return [new DOMRect(x, parseFloat(piece.style.top), (this.endOffset - this.startOffset) * 10, 20)] as unknown as DOMRectList;
  }
  const rects: DOMRect[] = [];
  for (let i = this.startOffset; i < this.endOffset; i++) {
    const x = (i % 8) * 10;
    const y = Math.floor(i / 8) * 20;
    const last = rects[rects.length - 1];
    if (last && last.y === y) rects[rects.length - 1] = new DOMRect(last.x, y, x + 10 - last.x, 20);
    else rects.push(new DOMRect(x, y, 10, 20));
  }
  return rects as unknown as DOMRectList;
}

describe("RichTextarea painting", () => {
  beforeEach(() => {
    vi.spyOn(Range.prototype, "getClientRects").mockImplementation(fixedPitchRects);
  });
  afterEach(() => vi.restoreAllMocks());

  // The field first measures after the first paint (a mount mid-page-switch must not force layout).
  const painted = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))));

  const pieces = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>(".rt-piece")].map((n) => ({
      text: n.textContent,
      cls: [...n.classList].filter((c) => c !== "rt-piece").join(" "),
      at: [n.style.left, n.style.top].join(","),
    }));

  it("draws each styled run where the text put it, markers upright", async () => {
    const { container } = render(<Field initial="a **b** *it*" onValue={() => {}} />);
    await painted();
    const drawn = pieces(container);
    expect(drawn).toContainEqual({ text: "b", cls: "rt-bold", at: "40px,0px" });
    expect(drawn).toContainEqual({ text: "it", cls: "rt-italic", at: "10px,20px" });
    expect(drawn.find((p) => p.at === "0px,20px")).toMatchObject({ text: "*" });
    expect(drawn.find((p) => p.text === "it")!.cls).not.toContain("muted");
  });

  it("leaves unstyled text to the textarea, drawing nothing over it", async () => {
    const { container } = render(<Field initial="just words" onValue={() => {}} />);
    await painted();
    expect(pieces(container)).toEqual([]);
    expect(screen.getByLabelText("field").className).not.toContain("rt-input");
  });

  it("splits a run at each line it wraps across", async () => {
    // The styled line after it puts the overlay in charge of drawing the text.
    const { container } = render(<Field initial={"abcdefghijklmnopqrst\n**b**"} onValue={() => {}} />);
    await painted();
    expect(screen.getByLabelText("field").className).toContain("rt-input");
    expect(pieces(container).slice(0, 3)).toEqual([
      { text: "abcdefgh", cls: "", at: "0px,0px" },
      { text: "ijklmnop", cls: "", at: "0px,20px" },
      { text: "qrst", cls: "", at: "0px,40px" },
    ]);
  });

  describe("a message taller than the field", () => {
    // Forty one-line paragraphs, each `**NN**x` plus its newline: exactly one 8-character line apiece.
    const long = Array.from({ length: 40 }, (_, i) => `**${String(i).padStart(2, "0")}**x`).join("\n");
    const bold = (container: HTMLElement) => pieces(container).filter((p) => p.cls === "rt-bold").map((p) => p.text);
    const scrolled = (field: HTMLElement, top: number) => {
      Object.defineProperty(field, "scrollTop", { configurable: true, value: top });
      fireEvent.scroll(field);
    };

    it("draws only the lines around what the field shows", async () => {
      const { container } = render(<Field initial={long} onValue={() => {}} />);
      const field = screen.getByLabelText("field");
      Object.defineProperty(field, "clientHeight", { configurable: true, value: 100 });
      await painted();
      // 100px shows 5 lines; a field's height either side draws lines 0..10.
      expect(bold(container)).toEqual(Array.from({ length: 11 }, (_, i) => String(i).padStart(2, "0")));
    });

    it("redraws when scrolled past the drawn lines", async () => {
      const { container } = render(<Field initial={long} onValue={() => {}} />);
      const field = screen.getByLabelText("field");
      Object.defineProperty(field, "clientHeight", { configurable: true, value: 100 });
      await painted();
      act(() => scrolled(field, 40));
      expect(bold(container)).toContain("00");
      act(() => scrolled(field, 600));
      const drawn = bold(container);
      expect(drawn).toContain("30");
      expect(drawn).toContain("39");
      expect(drawn).not.toContain("00");
    });

    it("draws everything in a field that has no layout", async () => {
      const { container } = render(<Field initial={long} onValue={() => {}} />);
      await painted();
      expect(bold(container)).toHaveLength(40);
    });
  });

  it("keeps a wrapped line on its own line when its first glyph also reports the line before", async () => {
    // iOS WebKit: a range starting a soft-wrapped line also yields a zero-width box at the previous line's end.
    vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
      const rects = [...fixedPitchRects.call(this)];
      const piece = this.startContainer.parentElement?.closest(".rt-piece");
      const i = this.startOffset;
      if (!piece && i > 0 && i % 8 === 0) rects.unshift(new DOMRect(80, (i / 8 - 1) * 20, 0, 20));
      return rects as unknown as DOMRectList;
    });
    const { container } = render(<Field initial={"abcdefghijklmnopqrst\n**b**"} onValue={() => {}} />);
    await painted();
    expect(pieces(container).slice(0, 3).map((p) => p.at)).toEqual(["0px,0px", "0px,20px", "0px,40px"]);
  });
});
