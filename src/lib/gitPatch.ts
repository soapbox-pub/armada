/**
 * NIP-34 patches (kind 1617) carry `git format-patch` output as their content:
 * mail headers, the commit message, a diffstat, then the diff. This reads one
 * into the parts a card shows. Everything is sender text, so it is bounded.
 */

export interface GitPatchFile {
  path: string;
  /** The path before a rename, when it differs. */
  from?: string;
  additions: number;
  deletions: number;
  status: "added" | "deleted" | "renamed" | "modified";
  binary: boolean;
}

export interface GitPatch {
  subject: string;
  /** `[PATCH 2/5]` → `{ index: 2, total: 5 }`. */
  series?: { index: number; total: number };
  /** The commit message below the subject, trailers included. */
  message: string;
  files: GitPatchFile[];
  additions: number;
  deletions: number;
  /** Raw diff text from the first `diff --git`, or empty. */
  diff: string;
}

/** Beyond this the diff is scanned no further; a card never needs more. */
const MAX_SCAN_CHARS = 512 * 1024;
const MAX_FILES = 500;

// The middle group is lazy-optional (`??`), so a bare `[PATCH 1/2]` leaves ` 1/2` to the series group.
const SUBJECT_PREFIX = /^\[(?:[^\]]*?\s)?PATCH(?:\s[^\]]*?)??(?:\s(\d+)\/(\d+))?\]\s*/i;

/** Strip `Subject: [PATCH v2 3/7] ` down to the commit's subject. */
function readSubject(raw: string): { subject: string; series?: GitPatch["series"] } {
  const line = raw.replace(/^Subject:\s*/i, "");
  const match = line.match(SUBJECT_PREFIX);
  if (!match) return { subject: line.trim() };
  const subject = line.slice(match[0].length).trim();
  const index = Number(match[1]);
  const total = Number(match[2]);
  return {
    subject,
    series: Number.isInteger(index) && Number.isInteger(total) && total > 1 && index > 0 ? { index, total } : undefined,
  };
}

function unquotePath(path: string): string {
  return path.replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, "");
}

export function parseGitPatch(content: string): GitPatch {
  const text = content.length > MAX_SCAN_CHARS ? content.slice(0, MAX_SCAN_CHARS) : content;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");

  // Mail headers (From/Date/Subject, with folded continuation lines) end at the first blank line.
  let i = 0;
  let subjectLine: string | undefined;
  const hasHeaders = /^(From [0-9a-f]{7,}|From:|Date:|Subject:)/.test(lines[0] ?? "");
  if (hasHeaders) {
    for (; i < lines.length && lines[i] !== ""; i++) {
      if (/^Subject:/i.test(lines[i])) {
        subjectLine = lines[i];
        while (i + 1 < lines.length && /^[ \t]/.test(lines[i + 1])) subjectLine += ` ${lines[++i].trim()}`;
      }
    }
    i++;
  }

  const diffStart = lines.findIndex((line, n) => n >= i && line.startsWith("diff --git "));
  const end = diffStart === -1 ? lines.length : diffStart;
  // The message ends at the `---` that opens the diffstat.
  const messageLines: string[] = [];
  for (let n = i; n < end; n++) {
    if (lines[n] === "---") break;
    messageLines.push(lines[n]);
  }
  if (subjectLine === undefined) {
    while (messageLines.length && !messageLines[0].trim()) messageLines.shift();
    subjectLine = messageLines.shift() ?? "";
  }
  const { subject, series } = readSubject(subjectLine);

  const files: GitPatchFile[] = [];
  let current: GitPatchFile | undefined;
  let additions = 0;
  let deletions = 0;
  if (diffStart !== -1) {
    for (let n = diffStart; n < lines.length; n++) {
      const line = lines[n];
      if (line.startsWith("diff --git ")) {
        if (files.length >= MAX_FILES) break;
        const match = line.match(/^diff --git ("?a\/.+?"?) ("?b\/.+?"?)$/);
        const from = match ? unquotePath(match[1]) : undefined;
        const path = match ? unquotePath(match[2]) : line.slice("diff --git ".length);
        current = { path, from: from !== path ? from : undefined, additions: 0, deletions: 0, status: from && from !== path ? "renamed" : "modified", binary: false };
        files.push(current);
        continue;
      }
      if (!current) continue;
      if (line.startsWith("new file mode")) current.status = "added";
      else if (line.startsWith("deleted file mode")) current.status = "deleted";
      else if (line.startsWith("Binary files") || line === "GIT binary patch") current.binary = true;
      else if (line === "-- ") {
        // format-patch's signature separator: the version line after it is not diff.
        current = undefined;
      } else if (/^(\+\+\+|---) (?:"?[ab]\/|\/dev\/null)/.test(line)) continue;
      else if (line.startsWith("+")) {
        current.additions++;
        additions++;
      } else if (line.startsWith("-")) {
        current.deletions++;
        deletions++;
      }
    }
  }

  return {
    subject,
    series,
    message: messageLines.join("\n").trim(),
    files,
    additions,
    deletions,
    diff: diffStart === -1 ? "" : lines.slice(diffStart).join("\n").replace(/\n-- \n[\s\S]*$/, ""),
  };
}
