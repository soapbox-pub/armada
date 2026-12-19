/** A shared time in the reader's zone and locale, in one of Discord's styles. */

const STYLES: Record<string, Intl.DateTimeFormatOptions> = {
  t: { timeStyle: "short" },
  T: { timeStyle: "medium" },
  d: { dateStyle: "short" },
  D: { dateStyle: "long" },
  f: { dateStyle: "long", timeStyle: "short" },
  F: { dateStyle: "full", timeStyle: "short" },
  s: { dateStyle: "short", timeStyle: "short" },
  S: { dateStyle: "short", timeStyle: "medium" },
  title: { dateStyle: "full", timeStyle: "long" },
};

// One formatter per locale and style: a handful while the app keeps one language.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, style: string): Intl.DateTimeFormat {
  const key = `${locale} ${style}`;
  let f = formatters.get(key);
  if (!f) {
    if (formatters.size >= 64) formatters.clear();
    f = new Intl.DateTimeFormat(locale, STYLES[style] ?? STYLES.f);
    formatters.set(key, f);
  }
  return f;
}

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 86400],
  ["month", 30 * 86400],
  ["week", 7 * 86400],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];

/** "in 3 hours", "2 days ago": the largest unit that fits at least once. */
export function relativeTimeText(unix: number, nowSecs: number, locale: string): string {
  const diff = unix - nowSecs;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, secs] of UNITS) {
    if (Math.abs(diff) >= secs) return rtf.format(Math.trunc(diff / secs), unit);
  }
  return rtf.format(Math.trunc(diff), "second");
}

export function formatSharedTime(unix: number, style: string, nowSecs: number, locale: string): string {
  return style === "R" ? relativeTimeText(unix, nowSecs, locale) : formatter(locale, style).format(unix * 1000);
}

/** The hover text: the full date and time with the reader's zone, and how far off it is. */
export function sharedTimeTitle(unix: number, nowSecs: number, locale: string): string {
  return `${formatter(locale, "title").format(unix * 1000)} · ${relativeTimeText(unix, nowSecs, locale)}`;
}
