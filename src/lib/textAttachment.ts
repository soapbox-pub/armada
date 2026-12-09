/** Largest attachment previewed inline; anything bigger stays a download row. */
export const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;

/** Extensions that are plain text, mapped to the code block's language (`""` = plain). */
const TEXT_EXTS: Readonly<Record<string, string>> = {
  txt: "", text: "", log: "", csv: "", tsv: "", md: "markdown", markdown: "markdown", rst: "",
  json: "json", jsonc: "json", json5: "json", ndjson: "json", jsonl: "json", geojson: "json",
  yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", cfg: "ini", conf: "ini", env: "ini", properties: "properties",
  xml: "xml", svg: "xml", plist: "xml", html: "xml", htm: "xml", css: "css", scss: "scss", less: "less",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  py: "python", rb: "ruby", rs: "rust", go: "go", java: "java", kt: "kotlin", kts: "kotlin", swift: "swift",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp", cs: "csharp", m: "objectivec", php: "php", pl: "perl",
  lua: "lua", r: "r", dart: "dart", scala: "scala", hs: "haskell", ex: "elixir", exs: "elixir", erl: "erlang",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash", ps1: "powershell", bat: "dos",
  sql: "sql", graphql: "graphql", gql: "graphql", proto: "protobuf", nix: "nix",
  diff: "diff", patch: "diff", makefile: "makefile", dockerfile: "dockerfile", gradle: "gradle",
  vue: "xml", svelte: "xml", tex: "latex", srt: "", vtt: "", asc: "", pem: "", gitignore: "",
};

/** `application/*` types that are text, mapped like {@link TEXT_EXTS}. */
const TEXT_MIMES: Readonly<Record<string, string>> = {
  "application/json": "json",
  "application/ld+json": "json",
  "application/x-ndjson": "json",
  "application/xml": "xml",
  "application/yaml": "yaml",
  "application/x-yaml": "yaml",
  "application/toml": "ini",
  "application/javascript": "javascript",
  "application/x-javascript": "javascript",
  "application/typescript": "typescript",
  "application/x-sh": "bash",
  "application/sql": "sql",
  "application/x-tex": "latex",
  "application/pgp-signature": "",
  "application/pgp-keys": "",
};

function extOf(name: string | undefined): string | undefined {
  const base = (name ?? "").split(/[/?#]/).filter(Boolean).pop()?.toLowerCase();
  if (!base) return undefined;
  const dot = base.lastIndexOf(".");
  // `Makefile`, `Dockerfile`, `.gitignore`: the whole name is the type.
  return dot <= 0 ? base.replace(/^\./, "") : base.slice(dot + 1);
}

/**
 * The code-block language for a text attachment (`""` when plain), or null when
 * it isn't one. Sender-declared, so it only picks a preview: the bytes are still
 * decoded as text, never rendered as markup, and refused if they aren't text.
 */
export function textAttachmentLanguage(mime: string | undefined, name: string | undefined): string | null {
  const ext = extOf(name);
  if (ext && Object.hasOwn(TEXT_EXTS, ext)) return TEXT_EXTS[ext];
  const m = (mime ?? "").split(";", 1)[0].trim().toLowerCase();
  if (Object.hasOwn(TEXT_MIMES, m)) return TEXT_MIMES[m];
  if (m.endsWith("+json")) return "json";
  if (m.endsWith("+xml")) return "xml";
  if (m.startsWith("text/")) {
    // `text/x-python` names its language; an unknown one just stays plain.
    const sub = m.slice(5).replace(/^x-/, "");
    if (Object.hasOwn(TEXT_EXTS, sub)) return TEXT_EXTS[sub];
    return sub === "plain" ? "" : sub;
  }
  return null;
}

/**
 * Decode bytes as UTF-8 text, or null when they aren't text: invalid UTF-8, a
 * NUL, or other control characters a text file doesn't carry.
 */
export function decodeTextPreview(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
  // Tab, LF, FF and CR are text; any other C0 control (or DEL) means a binary file.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(text)) return null;
  return text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}

/** The first `lines` lines of `text`, and whether anything was cut. */
export function textPreviewHead(text: string, lines: number): { head: string; truncated: boolean } {
  let at = -1;
  for (let i = 0; i < lines; i++) {
    at = text.indexOf("\n", at + 1);
    if (at === -1) return { head: text, truncated: false };
  }
  return { head: text.slice(0, at), truncated: true };
}
