import { Bold, ChevronRight, Code, EyeOff, Italic, Quote, Strikethrough, Underline, X, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { RichText } from "@/components/chat/useRichText";
import { useTextInk } from "@/contexts/TextInkContext";
import { useIsTouch } from "@/hooks/useIsMobile";
import { getCaretCoordinates } from "@/lib/caretCoordinates";
import type { FormatKind } from "@/lib/markdownFormat";
import { palette, readableColor, hexRgb } from "@/lib/textSpans/paint";
import { CHIP_COLORS, COLOR_NAMES, colorWord, type ColorChoice } from "@/lib/textSpans/spans";
import { cn } from "@/lib/utils";
import { defineMessages, FormattedMessage, useIntl, type MessageDescriptor } from "@/i18n";

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl+";

const LABELS = defineMessages({
  bold: { id: "formatToolbar.bold", defaultMessage: "Bold" },
  italic: { id: "formatToolbar.italic", defaultMessage: "Italic" },
  underline: { id: "formatToolbar.underline", defaultMessage: "Underline" },
  strike: { id: "formatToolbar.strikethrough", defaultMessage: "Strikethrough" },
  code: { id: "formatToolbar.code", defaultMessage: "Code" },
  spoiler: { id: "formatToolbar.spoiler", defaultMessage: "Spoiler" },
  quote: { id: "formatToolbar.quote", defaultMessage: "Quote" },
});

const BUTTONS: ReadonlyArray<{ kind: FormatKind; label: MessageDescriptor; keys: string; icon: LucideIcon }> = [
  { kind: "bold", label: LABELS.bold, keys: `${MOD}B`, icon: Bold },
  { kind: "italic", label: LABELS.italic, keys: `${MOD}I`, icon: Italic },
  { kind: "underline", label: LABELS.underline, keys: `${MOD}U`, icon: Underline },
  { kind: "strike", label: LABELS.strike, keys: `${MOD}Shift+X`, icon: Strikethrough },
  { kind: "code", label: LABELS.code, keys: `${MOD}E`, icon: Code },
  { kind: "spoiler", label: LABELS.spoiler, keys: `${MOD}Shift+H`, icon: EyeOff },
  { kind: "quote", label: LABELS.quote, keys: `${MOD}Shift+>`, icon: Quote },
];

const GRADIENT_DEFAULT = ["hotpink", "deepskyblue"] as const;

interface ToolbarState {
  top: number;
  left: number;
  /** Above the selection (anchored by its bottom edge) or below it. */
  above: boolean;
  active: ReadonlySet<FormatKind>;
  /** The colour hugging the selection, as `effect:#hex,…`, or "" for none. */
  color: string;
}

/** Room left above a touch selection for the platform's own cut/copy/paste bar. */
const TOUCH_CALLOUT_GAP = 52;

function sameState(a: ToolbarState | null, b: ToolbarState | null): boolean {
  if (!a || !b) return a === b;
  return a.top === b.top && a.left === b.left && a.above === b.above && a.color === b.color
    && a.active.size === b.active.size && [...a.active].every((k) => b.active.has(k));
}

/** Pointer-down, prevented: the textarea keeps focus and its selection. */
function press(action: () => void) {
  return (e: ReactPointerEvent) => {
    e.preventDefault();
    action();
  };
}

/** Discord-style formatting bar over a non-empty textarea selection. */
export function FormatToolbar({ rich, textEffects = false }: { rich: RichText; textEffects?: boolean }) {
  const intl = useIntl();
  const [state, setState] = useState<ToolbarState | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  const [syntaxOpen, setSyntaxOpen] = useState(false);
  const isTouch = useIsTouch();
  const { textareaRef, handle } = rich;
  const barRef = useRef<HTMLDivElement>(null);
  const updateRef = useRef<() => void>(() => {});

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    let frame = 0;
    // Not mid-drag: the bar would chase the pointer.
    let dragging = false;

    const compute = (): ToolbarState | null => {
      if (dragging || document.activeElement !== el || el.selectionStart === el.selectionEnd) return null;
      const rect = el.getBoundingClientRect();
      const start = getCaretCoordinates(el, el.selectionStart);
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 20;
      const startY = Math.min(Math.max(rect.top + start.top, rect.top), rect.bottom - lineHeight);
      const gap = isTouch ? TOUCH_CALLOUT_GAP : 6;
      const height = barRef.current?.offsetHeight || 48;
      const end = getCaretCoordinates(el, el.selectionEnd);
      const below = Math.min(rect.top + end.top, rect.bottom - lineHeight) + lineHeight + 6;
      const roomAbove = startY - gap - 8;
      const roomBelow = window.innerHeight - below - 8;
      // Where it fits, above first; with the colour panel open it may fit neither, so the roomier side.
      const above = roomAbove >= height || (roomBelow < height && roomAbove > roomBelow);
      const top = above ? startY - gap : below;
      const width = barRef.current?.offsetWidth || (BUTTONS.length + (textEffects ? 1 : 0)) * (isTouch ? 46 : 34) + 8;
      const left = Math.max(8, Math.min(rect.left + start.left - 8, window.innerWidth - width - 8));
      const color = textEffects ? handle.selectionColor() : undefined;
      return {
        top: Math.round(top),
        left: Math.round(left),
        above,
        active: handle.selectionFormats(),
        color: color ? `${color.effect}:${color.colors.join(",")}` : "",
      };
    };
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = compute();
        if (!next) setColorOpen(false);
        setState((prev) => (sameState(prev, next) ? prev : next));
      });
    };
    updateRef.current = update;
    const onPointerDown = () => {
      dragging = true;
      setState(null);
      setColorOpen(false);
    };
    const onPointerUp = () => {
      if (!dragging) return;
      dragging = false;
      update();
    };

    el.addEventListener("select", update);
    el.addEventListener("keyup", update);
    el.addEventListener("input", update);
    el.addEventListener("focus", update);
    el.addEventListener("blur", update);
    el.addEventListener("scroll", update);
    el.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("resize", update);
    document.addEventListener("selectionchange", update);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("select", update);
      el.removeEventListener("keyup", update);
      el.removeEventListener("input", update);
      el.removeEventListener("focus", update);
      el.removeEventListener("blur", update);
      el.removeEventListener("scroll", update);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("resize", update);
      document.removeEventListener("selectionchange", update);
    };
  }, [textareaRef, handle, isTouch, textEffects]);

  // The panel changes the bar's size, so where it fits.
  useLayoutEffect(() => updateRef.current(), [colorOpen, syntaxOpen]);

  if (!state) return null;

  const colorLabel = intl.formatMessage({ id: "formatToolbar.color", defaultMessage: "{word, select, colour {Colour} other {Color}}" }, { word: colorWord(intl.locale) });

  return createPortal(
    <div
      role="toolbar"
      aria-label={intl.formatMessage({ id: "formatToolbar.label", defaultMessage: "Text formatting" })}
      data-format-toolbar
      className="fixed z-[300] vessel-lift pointer-events-auto"
      style={{ top: state.top, left: state.left, transform: state.above ? "translateY(-100%)" : undefined }}
    >
      <div ref={barRef} className="vessel flex flex-col animate-in fade-in-0 zoom-in-95 duration-100">
        <div className="flex items-center gap-0.5 p-1">
          {BUTTONS.map(({ kind, label: labelMessage, keys, icon: Icon }) => {
            const label = intl.formatMessage(labelMessage);
            const pressed = state.active.has(kind);
            return (
              <button
                key={kind}
                type="button"
                tabIndex={-1}
                aria-label={label}
                aria-pressed={pressed}
                title={`${label} (${keys})`}
                onPointerDown={press(() => handle.format(kind))}
                className={toolButton(pressed)}
              >
                <Icon className="size-4" />
              </button>
            );
          })}
          {textEffects && (
            <>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-foreground/15" />
              <button
                type="button"
                tabIndex={-1}
                aria-label={colorLabel}
                aria-expanded={colorOpen}
                title={colorLabel}
                onPointerDown={press(() => setColorOpen((o) => !o))}
                className={toolButton(colorOpen || state.color !== "")}
              >
                <span
                  aria-hidden
                  className="size-3.5 rounded-full"
                  style={{ background: "conic-gradient(from 200deg, #ff5f6d, #ffc371, #7dff8a, #4fd1ff, #a77bff, #ff5fd2, #ff5f6d)" }}
                />
              </button>
            </>
          )}
        </div>
        {textEffects && colorOpen && (
          <ColorPanel
            current={state.color}
            syntaxOpen={syntaxOpen}
            onSyntax={() => setSyntaxOpen((o) => !o)}
            onChoose={(choice) => handle.color(choice)}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}

function toolButton(pressed: boolean): string {
  return cn(
    "flex size-8 touch:size-11 items-center justify-center clip-corner transition-colors",
    pressed
      ? "bg-primary/15 text-primary"
      : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
  );
}

/** The colours on offer, a cheat sheet for typing them, and what a reader will see. */
function ColorPanel({ current, syntaxOpen, onSyntax, onChoose }: {
  current: string;
  syntaxOpen: boolean;
  onSyntax: () => void;
  onChoose: (choice: ColorChoice | null) => void;
}) {
  const intl = useIntl();
  const ink = useTextInk();
  const word = colorWord(intl.locale);
  const effect = current.split(":")[0];

  // Each effect's label is drawn in the colours it sends, floored to the theme like a message.
  const { rainbow, gradient } = useMemo(() => {
    const stops = (kind: "rainbow" | "gradient", colors: string[]) => {
      const at = palette({ effect: kind, colors }, 7, ink);
      return `linear-gradient(90deg, ${Array.from({ length: 7 }, (_, i) => at(i)).join(", ")})`;
    };
    return {
      rainbow: stops("rainbow", []),
      gradient: stops("gradient", GRADIENT_DEFAULT.map((n) => COLOR_NAMES.get(n)!)),
    };
  }, [ink]);

  const effectButton = (pressed: boolean) => cn(
    "flex-1 h-8 touch:h-11 clip-corner text-sm font-semibold transition-colors",
    pressed ? "bg-primary/15 ring-1 ring-inset ring-primary/40" : "bg-foreground/[0.06] hover:bg-foreground/10",
  );
  const removeLabel = intl.formatMessage({ id: "formatToolbar.noColor", defaultMessage: "{word, select, colour {Remove colour} other {Remove color}}" }, { word });
  const syntax: Array<[string, ReactNode]> = [
    [`<${word} red>…</${word}>`, <FormattedMessage id="formatToolbar.syntax.solid" defaultMessage="name or #hex" />],
    ["<gradient pink blue>…</gradient>", <FormattedMessage id="formatToolbar.syntax.gradient" defaultMessage="{word, select, colour {2 to 6 colours} other {2 to 6 colors}}" values={{ word }} />],
    ["<rainbow>…</rainbow>", <FormattedMessage id="formatToolbar.rainbow" defaultMessage="Rainbow" />],
    ["/rainbow text", <FormattedMessage id="formatToolbar.syntax.command" defaultMessage="the whole message" />],
    ["<t:UNIX:R>", <FormattedMessage id="formatToolbar.syntax.time" defaultMessage="a time, in each reader's zone" />],
  ];

  return (
    <div className="w-0 min-w-full border-t border-foreground/10 px-2.5 pb-2.5">
      <div className="grid grid-cols-6 justify-items-center gap-y-2 py-2.5">
        {CHIP_COLORS.map((name) => {
          const hex = COLOR_NAMES.get(name)!;
          const pressed = current === `solid:${hex}`;
          return (
            <button
              key={name}
              type="button"
              tabIndex={-1}
              aria-label={name}
              aria-pressed={pressed}
              title={name}
              onPointerDown={press(() => onChoose({ effect: "solid", color: name }))}
              className={cn(
                "size-6 touch:size-9 rounded-full shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12)] transition-shadow",
                pressed ? "ring-2 ring-foreground ring-offset-2 ring-offset-popover" : "hover:ring-2 hover:ring-foreground/60 hover:ring-offset-2 hover:ring-offset-popover",
              )}
              style={{ background: readableColor(hexRgb(hex), ink) }}
            />
          );
        })}
      </div>
      <div className="flex gap-1.5 pb-2">
        <button type="button" tabIndex={-1} aria-pressed={effect === "rainbow"} onPointerDown={press(() => onChoose({ effect: "rainbow" }))} className={effectButton(effect === "rainbow")}>
          <span className="bg-clip-text text-transparent" style={{ backgroundImage: rainbow }}>
            <FormattedMessage id="formatToolbar.rainbow" defaultMessage="Rainbow" />
          </span>
        </button>
        <button type="button" tabIndex={-1} aria-pressed={effect === "gradient"} onPointerDown={press(() => onChoose({ effect: "gradient", colors: GRADIENT_DEFAULT }))} className={effectButton(effect === "gradient")}>
          <span className="bg-clip-text text-transparent" style={{ backgroundImage: gradient }}>
            <FormattedMessage id="formatToolbar.gradient" defaultMessage="Gradient" />
          </span>
        </button>
        {current !== "" && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={removeLabel}
            title={removeLabel}
            onPointerDown={press(() => onChoose(null))}
            className="flex size-8 touch:size-11 shrink-0 items-center justify-center clip-corner bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        )}
      </div>
      <div className="border-t border-foreground/10 pt-1.5">
        <button
          type="button"
          tabIndex={-1}
          aria-expanded={syntaxOpen}
          onPointerDown={press(onSyntax)}
          className="flex items-center gap-1 py-0.5 text-xs text-muted-foreground hover:text-foreground touch:py-2"
        >
          <ChevronRight className={cn("size-3.5 transition-transform", syntaxOpen && "rotate-90")} />
          <FormattedMessage id="formatToolbar.syntax.toggle" defaultMessage="Type it instead" />
        </button>
        {syntaxOpen && (
          <dl className="mt-1.5 space-y-1 text-xs">
            {syntax.map(([code, what]) => (
              <div key={code}>
                <dt className="inline"><code className="rounded bg-foreground/[0.06] px-1 font-mono text-[11px] text-foreground">{code}</code></dt>
                <dd className="ml-1.5 inline text-muted-foreground">{what}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
        <FormattedMessage
          id="formatToolbar.colorNote"
          defaultMessage="Shows in Armada and Vector. {word, select, colour {Colours} other {Colors}} are adjusted to stay readable on each reader's theme."
          values={{ word }}
        />
      </p>
    </div>
  );
}
