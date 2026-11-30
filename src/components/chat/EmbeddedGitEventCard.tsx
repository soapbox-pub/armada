import {
  ChevronDown, ChevronRight, CircleCheck, CircleDashed, CircleDot, CircleX, FileDiff, FolderGit2, GitBranch,
  GitCommitHorizontal, GitPullRequest, GitPullRequestArrow, Tag,
} from "lucide-react";
import { useMemo, useState } from "react";

import type { ComponentType } from "react";

import { Badge } from "@/components/ui/badge";
import { publicRelayHints, useEvent } from "@/hooks/useEvent";
import { gitEventRepositories, useGitEventStatus } from "@/hooks/useGitEventStatus";
import {
  GIT_ISSUE_KIND,
  GIT_PATCH_KIND,
  GIT_PULL_REQUEST_KIND,
  GIT_PULL_REQUEST_UPDATE_KIND,
  GIT_REPOSITORY_STATE_KIND,
  GIT_STATUS_APPLIED_KIND,
  GIT_STATUS_CLOSED_KIND,
  GIT_STATUS_DRAFT_KIND,
  GIT_STATUS_OPEN_KIND,
  type GitStatusKind,
} from "@/lib/gitActivity";
import { parseGitPatch, type GitPatch, type GitPatchFile } from "@/lib/gitPatch";
import { gitBodyPreview } from "@/lib/gitSummary";
import { gitworkshopRepositoryUrl } from "@/lib/gitworkshopUrl";
import { externalUrl } from "@/lib/sanitizeUrl";
import { cn } from "@/lib/utils";
import { FormattedMessage, defineMessages, useIntl, type MessageDescriptor } from "@/i18n";
import { GIT_KIND_LABELS } from "@/lib/gitEventKinds";

import type { NostrRumor } from "@/lib/nostrRumor";

type DisplayStatus = "open" | "draft" | "closed" | "merged" | "resolved" | "applied";

const STATUS_LABELS = defineMessages({
  open: { id: "gitEventCard.status.open", defaultMessage: "Open" },
  draft: { id: "gitEventCard.status.draft", defaultMessage: "Draft" },
  closed: { id: "gitEventCard.status.closed", defaultMessage: "Closed" },
  merged: { id: "gitEventCard.status.merged", defaultMessage: "Merged" },
  resolved: { id: "gitEventCard.status.resolved", defaultMessage: "Resolved" },
  applied: { id: "gitEventCard.status.applied", defaultMessage: "Applied" },
}) satisfies Record<DisplayStatus, MessageDescriptor>;

const STATUS_STYLE: Record<DisplayStatus, { Icon: ComponentType<{ className?: string }>; className: string }> = {
  open: { Icon: CircleDot, className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  draft: { Icon: CircleDashed, className: "bg-secondary text-muted-foreground" },
  closed: { Icon: CircleX, className: "bg-red-500/15 text-red-600 dark:text-red-400" },
  merged: { Icon: CircleCheck, className: "bg-violet-500/15 text-violet-600 dark:text-violet-400" },
  resolved: { Icon: CircleCheck, className: "bg-violet-500/15 text-violet-600 dark:text-violet-400" },
  applied: { Icon: CircleCheck, className: "bg-violet-500/15 text-violet-600 dark:text-violet-400" },
};

/** What a status kind means for the kind of event it is about. */
function displayStatus(statusKind: GitStatusKind | undefined, rootKind: number | undefined): DisplayStatus {
  switch (statusKind) {
    case GIT_STATUS_CLOSED_KIND: return "closed";
    case GIT_STATUS_DRAFT_KIND: return "draft";
    case GIT_STATUS_APPLIED_KIND:
      return rootKind === GIT_ISSUE_KIND ? "resolved" : rootKind === GIT_PATCH_KIND ? "applied" : "merged";
    default: return "open";
  }
}

function StatusBadge({ status }: { status: DisplayStatus }) {
  const { Icon, className } = STATUS_STYLE[status];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-1.5 py-px text-2xs font-medium shrink-0", className)}>
      <Icon className="size-3" />
      <FormattedMessage {...STATUS_LABELS[status]} />
    </span>
  );
}

const tagValue = (event: NostrRumor, name: string) => event.tags.find(([n]) => n === name)?.[1]?.trim() || undefined;
const shortCommit = (sha: string | undefined) => (sha && /^[0-9a-f]{7,64}$/i.test(sha) ? sha.slice(0, 8) : undefined);

/** The issue, PR or patch a status or update event is about: its root `e`/`E` tag. */
function rootReference(event: NostrRumor): { id: string; relay?: string; author?: string } | undefined {
  const tag = event.kind === GIT_PULL_REQUEST_UPDATE_KIND
    ? event.tags.find(([n]) => n === "E")
    : event.tags.find(([n, , , marker]) => n === "e" && marker === "root") ?? event.tags.find(([n]) => n === "e");
  const id = tag?.[1];
  if (!id || !/^[0-9a-f]{64}$/.test(id)) return undefined;
  const author = event.kind === GIT_PULL_REQUEST_UPDATE_KIND ? tag?.[3] : event.tags.find(([n]) => n === "p")?.[1];
  return { id, relay: tag?.[2] || undefined, author: author && /^[0-9a-f]{64}$/.test(author) ? author : undefined };
}

/** Subject an issue, PR or patch is known by. */
function rootSubject(event: NostrRumor): string {
  if (event.kind === GIT_PATCH_KIND) return parseGitPatch(event.content).subject;
  return tagValue(event, "subject") ?? event.content.split("\n").find((l) => l.trim())?.trim() ?? "";
}

/**
 * A NIP-34 event as a card body: issues, pull requests and patches with their
 * live status, patches with their diffstat and diff, status changes and PR
 * updates with what they're about, and repository state with its refs.
 */
export function EmbeddedGitEventCard({ event }: { event: NostrRumor }) {
  switch (event.kind) {
    case GIT_ISSUE_KIND:
    case GIT_PULL_REQUEST_KIND:
      return <TicketBody event={event} />;
    case GIT_PATCH_KIND:
      return <PatchBody event={event} />;
    case GIT_PULL_REQUEST_UPDATE_KIND:
    case GIT_STATUS_OPEN_KIND:
    case GIT_STATUS_APPLIED_KIND:
    case GIT_STATUS_CLOSED_KIND:
    case GIT_STATUS_DRAFT_KIND:
      return <ReferenceBody event={event} />;
    case GIT_REPOSITORY_STATE_KIND:
      return <RepositoryStateBody event={event} />;
    default:
      return null;
  }
}

/** The repository line: owner's identifier, linked to its GitWorkshop page. */
function RepositoryLine({ event, identifier: identifierProp }: { event: NostrRumor; identifier?: string }) {
  const repository = useMemo(() => gitEventRepositories(event)[0], [event]);
  const identifier = identifierProp ?? repository?.identifier;
  if (!identifier) return null;
  const owner = repository?.owner ?? event.pubkey;
  const href = externalUrl(gitworkshopRepositoryUrl(owner, identifier, repository?.relayHint));
  const body = (
    <>
      <FolderGit2 className="size-3 shrink-0" />
      <span className="truncate font-mono">{identifier}</span>
    </>
  );
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center gap-1 min-w-0 max-w-full text-xs text-muted-foreground hover:text-primary transition-colors"
    >
      {body}
    </a>
  ) : (
    <span className="inline-flex items-center gap-1 min-w-0 max-w-full text-xs text-muted-foreground">{body}</span>
  );
}

function Labels({ event }: { event: NostrRumor }) {
  const labels = useMemo(
    () => [...new Set(event.tags
      .filter(([n, v]) => n === "t" && v?.trim() && v !== "root" && v !== "root-revision")
      .map(([, v]) => v.trim().toLowerCase()))].slice(0, 6),
    [event.tags],
  );
  if (labels.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {labels.map((label) => (
        <Badge key={label} variant="secondary" className="text-2xs font-medium">{label}</Badge>
      ))}
    </div>
  );
}

function TicketBody({ event }: { event: NostrRumor }) {
  const status = useGitEventStatus(event);
  const subject = rootSubject(event);
  const preview = useMemo(() => {
    // An issue's subject often repeats as the body's first line.
    const body = tagValue(event, "subject") ? event.content : event.content.replace(/^[^\n]*\n?/, "");
    return gitBodyPreview(body, 280).text;
  }, [event]);
  const Icon = event.kind === GIT_ISSUE_KIND ? CircleDot : GitPullRequest;
  const branch = tagValue(event, "branch-name");
  const tip = shortCommit(tagValue(event, "c"));

  return (
    <div className="space-y-1.5 min-w-0">
      <div className="flex items-start gap-2 min-w-0">
        <Icon className={cn("size-4 mt-0.5 shrink-0", event.kind === GIT_ISSUE_KIND ? "text-emerald-500" : "text-violet-500")} />
        <span className="text-chat font-semibold leading-snug break-words min-w-0 flex-1 line-clamp-2">{subject}</span>
        <StatusBadge status={displayStatus(status?.kind, event.kind)} />
      </div>
      <RepositoryLine event={event} />
      {(branch || tip) && (
        <div className="flex items-center gap-3 min-w-0 text-xs text-muted-foreground">
          {branch && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <GitBranch className="size-3 shrink-0" />
              <code className="truncate font-mono">{branch}</code>
            </span>
          )}
          {tip && (
            <span className="inline-flex items-center gap-1 shrink-0">
              <GitCommitHorizontal className="size-3 shrink-0" />
              <code className="font-mono">{tip}</code>
            </span>
          )}
        </div>
      )}
      {preview && <p className="text-sm leading-relaxed text-foreground/90 line-clamp-3 break-words">{preview}</p>}
      <Labels event={event} />
    </div>
  );
}

/** Files listed before "and N more". */
const PATCH_FILES_SHOWN = 5;
/** Diff lines rendered once expanded; the rest is on GitWorkshop. */
const DIFF_LINES_SHOWN = 400;

function PatchBody({ event }: { event: NostrRumor }) {
  const patch = useMemo(() => parseGitPatch(event.content), [event.content]);
  const isRoot = event.tags.some(([n, v]) => n === "t" && v === "root");
  const isRevision = event.tags.some(([n, v]) => n === "t" && v === "root-revision");
  // Only a series' first patch carries a status; replies to it don't.
  const status = useGitEventStatus(isRoot || isRevision ? event : undefined);
  const commit = shortCommit(tagValue(event, "commit"));
  const branch = tagValue(event, "branch-name");
  const message = useMemo(() => gitBodyPreview(patch.message, 240).text, [patch.message]);

  return (
    <div className="space-y-1.5 min-w-0">
      <div className="flex items-start gap-2 min-w-0">
        <FileDiff className="size-4 mt-0.5 shrink-0 text-orange-500" />
        <span className="text-chat font-semibold leading-snug break-words min-w-0 flex-1 line-clamp-2">
          {patch.subject || <FormattedMessage {...GIT_KIND_LABELS.patch} />}
        </span>
        {(isRoot || isRevision) && <StatusBadge status={displayStatus(status?.kind, GIT_PATCH_KIND)} />}
      </div>
      <div className="flex items-center gap-3 min-w-0">
        <RepositoryLine event={event} />
        {branch && (
          <span className="inline-flex items-center gap-1 min-w-0 text-xs text-muted-foreground">
            <GitBranch className="size-3 shrink-0" />
            <code className="truncate font-mono">{branch}</code>
          </span>
        )}
        {commit && (
          <span className="inline-flex items-center gap-1 shrink-0 text-xs text-muted-foreground">
            <GitCommitHorizontal className="size-3 shrink-0" />
            <code className="font-mono">{commit}</code>
          </span>
        )}
        {patch.series && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            <FormattedMessage
              id="gitEventCard.patch.series"
              defaultMessage="{index} of {total}"
              values={{ index: patch.series.index, total: patch.series.total }}
            />
          </span>
        )}
        {isRevision && (
          <span className="shrink-0 text-xs text-muted-foreground">
            <FormattedMessage id="gitEventCard.patch.revision" defaultMessage="Revision" />
          </span>
        )}
      </div>
      {message && <p className="text-sm leading-relaxed text-foreground/90 line-clamp-3 break-words">{message}</p>}
      {patch.files.length > 0 && <PatchFiles patch={patch} />}
    </div>
  );
}

function DiffStatBar({ additions, deletions }: { additions: number; deletions: number }) {
  const total = additions + deletions;
  const green = total === 0 ? 0 : Math.round((additions / total) * 5);
  return (
    <span className="inline-flex gap-px shrink-0" aria-hidden>
      {Array.from({ length: 5 }, (_, i) => (
        <span
          key={i}
          className={cn(
            "size-1.5 rounded-[1px]",
            total === 0 ? "bg-muted-foreground/25" : i < green ? "bg-emerald-500" : "bg-red-500",
          )}
        />
      ))}
    </span>
  );
}

function PatchFiles({ patch }: { patch: GitPatch }) {
  const [expanded, setExpanded] = useState(false);
  const shown = patch.files.slice(0, PATCH_FILES_SHOWN);

  return (
    <div className="clip-hairline-lg [--edge:var(--border)/0.5] [--fill:var(--background)/0.4] [--fill-hover:var(--background)/0.4] overflow-hidden" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 px-2.5 py-1.5 bg-secondary/30 border-b border-border/50 text-2xs text-muted-foreground">
        <span>
          <FormattedMessage
            id="gitEventCard.patch.filesChanged"
            defaultMessage="{count, plural, one {# file changed} other {# files changed}}"
            values={{ count: patch.files.length }}
          />
        </span>
        <span className="ml-auto font-mono tabular-nums text-emerald-600 dark:text-emerald-400">+{patch.additions}</span>
        <span className="font-mono tabular-nums text-red-600 dark:text-red-400">−{patch.deletions}</span>
        <DiffStatBar additions={patch.additions} deletions={patch.deletions} />
      </div>
      {!expanded && (
        <div className="py-0.5">
          {shown.map((file, i) => <PatchFileRow key={`${file.path}-${i}`} file={file} />)}
          {patch.files.length > shown.length && (
            <p className="px-2.5 py-0.5 text-2xs text-muted-foreground">
              <FormattedMessage
                id="gitEventCard.patch.moreFiles"
                defaultMessage="{count, plural, one {and # more file} other {and # more files}}"
                values={{ count: patch.files.length - shown.length }}
              />
            </p>
          )}
        </div>
      )}
      {expanded && <DiffView diff={patch.diff} />}
      {patch.diff && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
          className="flex w-full items-center gap-1 px-2.5 py-1 touch:py-2.5 border-t border-border/50 text-2xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary/30 transition-colors"
        >
          {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          {expanded ? (
            <FormattedMessage id="gitEventCard.patch.hideDiff" defaultMessage="Hide diff" />
          ) : (
            <FormattedMessage id="gitEventCard.patch.showDiff" defaultMessage="Show diff" />
          )}
        </button>
      )}
    </div>
  );
}

const FILE_STATUS_CLASS: Record<GitPatchFile["status"], string> = {
  added: "text-emerald-600 dark:text-emerald-400",
  deleted: "text-red-600 dark:text-red-400",
  renamed: "text-sky-600 dark:text-sky-400",
  modified: "text-foreground/90",
};

function PatchFileRow({ file }: { file: GitPatchFile }) {
  return (
    <div className="flex items-center gap-2 px-2.5 py-0.5 text-xs min-w-0">
      <code className={cn("min-w-0 flex-1 truncate font-mono", FILE_STATUS_CLASS[file.status])} title={file.from ? `${file.from} → ${file.path}` : file.path}>
        {file.path}
      </code>
      {file.binary ? (
        <span className="shrink-0 text-2xs text-muted-foreground">
          <FormattedMessage id="gitEventCard.patch.binary" defaultMessage="binary" />
        </span>
      ) : (
        <span className="shrink-0 font-mono text-2xs tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>{" "}
          <span className="text-red-600 dark:text-red-400">−{file.deletions}</span>
        </span>
      )}
    </div>
  );
}

function diffLineClass(line: string): string {
  if (line.startsWith("diff --git ")) return "bg-secondary/60 text-foreground font-semibold mt-1 first:mt-0";
  if (line.startsWith("@@")) return "text-sky-600 dark:text-sky-400 bg-sky-500/5";
  if (line.startsWith("+++") || line.startsWith("---")) return "text-muted-foreground";
  if (line.startsWith("+")) return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  if (line.startsWith("-")) return "bg-red-500/10 text-red-700 dark:text-red-300";
  if (/^(index |new file mode|deleted file mode|similarity index|rename (from|to) |old mode|new mode)/.test(line)) return "text-muted-foreground";
  return "text-foreground/80";
}

/** The diff, coloured by line, capped at {@link DIFF_LINES_SHOWN} lines. Rendered only once expanded. */
function DiffView({ diff }: { diff: string }) {
  const { lines, hidden } = useMemo(() => {
    const all = diff.split("\n");
    return { lines: all.slice(0, DIFF_LINES_SHOWN), hidden: Math.max(0, all.length - DIFF_LINES_SHOWN) };
  }, [diff]);

  return (
    <div className="max-h-[360px] overflow-auto">
      <pre className="min-w-max py-1 font-mono text-2xs leading-[1.45]">
        {lines.map((line, i) => (
          <div key={i} className={cn("px-2.5 whitespace-pre", diffLineClass(line))}>{line || " "}</div>
        ))}
      </pre>
      {hidden > 0 && (
        <p className="px-2.5 py-1 text-2xs text-muted-foreground">
          <FormattedMessage
            id="gitEventCard.patch.moreLines"
            defaultMessage="{count, plural, one {# more line} other {# more lines}}"
            values={{ count: hidden }}
          />
        </p>
      )}
    </div>
  );
}

const STATUS_VERBS = defineMessages({
  open: { id: "gitEventCard.verb.reopened", defaultMessage: "Reopened" },
  draft: { id: "gitEventCard.verb.draft", defaultMessage: "Marked as draft" },
  closed: { id: "gitEventCard.verb.closed", defaultMessage: "Closed" },
  merged: { id: "gitEventCard.verb.merged", defaultMessage: "Merged" },
  resolved: { id: "gitEventCard.verb.resolved", defaultMessage: "Resolved" },
  applied: { id: "gitEventCard.verb.applied", defaultMessage: "Applied" },
  update: { id: "gitEventCard.verb.update", defaultMessage: "Pushed an update" },
});

/** A status change or PR update: what happened, to which issue/PR/patch, and any note left with it. */
function ReferenceBody({ event }: { event: NostrRumor }) {
  const intl = useIntl();
  const ref = useMemo(() => rootReference(event), [event]);
  const hints = useMemo(() => publicRelayHints([
    ...(ref?.relay ? [ref.relay] : []),
    ...gitEventRepositories(event).flatMap((a) => (a.relayHint ? [a.relayHint] : [])),
  ]), [ref, event]);
  const { data: root, isLoading } = useEvent(ref?.id, hints, ref?.author);
  const isUpdate = event.kind === GIT_PULL_REQUEST_UPDATE_KIND;
  const status = isUpdate ? undefined : displayStatus(event.kind as GitStatusKind, root?.kind);
  const { Icon, className } = status ? STATUS_STYLE[status] : { Icon: GitPullRequestArrow, className: "text-violet-500" };
  const verb = intl.formatMessage(status ? STATUS_VERBS[status] : STATUS_VERBS.update);
  const subject = root ? rootSubject(root) : undefined;
  const RootIcon = root?.kind === GIT_ISSUE_KIND ? CircleDot : root?.kind === GIT_PATCH_KIND ? FileDiff : GitPullRequest;
  const note = useMemo(() => (isUpdate ? "" : gitBodyPreview(event.content, 200).text), [event.content, isUpdate]);
  const tip = isUpdate ? shortCommit(tagValue(event, "c")) : undefined;

  return (
    <div className="space-y-1.5 min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        <span className={cn("grid place-items-center size-6 rounded-full shrink-0", status ? className : "bg-violet-500/15 text-violet-500")}>
          <Icon className="size-3.5" />
        </span>
        <span className="text-sm font-semibold shrink-0">{verb}</span>
        {tip && (
          <code className="font-mono text-xs text-muted-foreground shrink-0">{tip}</code>
        )}
      </div>
      {(subject || isLoading) && (
        <div className="flex items-start gap-2 min-w-0 pl-1">
          <RootIcon className="size-3.5 mt-0.5 shrink-0 text-muted-foreground" />
          <span className={cn("text-sm leading-snug break-words min-w-0 line-clamp-2", !subject && "text-muted-foreground")}>
            {subject ?? "…"}
          </span>
        </div>
      )}
      <RepositoryLine event={root ?? event} />
      {note && <p className="text-sm leading-relaxed text-foreground/90 line-clamp-3 break-words">{note}</p>}
    </div>
  );
}

interface RepositoryRef {
  name: string;
  type: "branch" | "tag";
  commit?: string;
}

/** Branches shown before "and N more". */
const REFS_SHOWN = 6;

function RepositoryStateBody({ event }: { event: NostrRumor }) {
  const identifier = tagValue(event, "d");
  const { refs, head } = useMemo(() => {
    const refs: RepositoryRef[] = [];
    let head: string | undefined;
    for (const [name, value] of event.tags) {
      if (name === "HEAD") head = value?.replace(/^ref:\s*refs\/heads\//, "");
      else if (name?.startsWith("refs/heads/")) refs.push({ name: name.slice("refs/heads/".length), type: "branch", commit: shortCommit(value) });
      else if (name?.startsWith("refs/tags/") && !name.endsWith("^{}")) refs.push({ name: name.slice("refs/tags/".length), type: "tag", commit: shortCommit(value) });
    }
    // HEAD first, then the other branches, then tags, each in the event's order.
    refs.sort((a, b) => Number(b.name === head) - Number(a.name === head) || Number(a.type === "tag") - Number(b.type === "tag"));
    return { refs, head };
  }, [event.tags]);
  const branches = refs.filter((r) => r.type === "branch").length;
  const tags = refs.length - branches;

  return (
    <div className="space-y-1.5 min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        <GitBranch className="size-4 shrink-0 text-primary" />
        {identifier && <span className="text-chat font-semibold truncate font-mono">{identifier}</span>}
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          <FormattedMessage
            id="gitEventCard.state.counts"
            defaultMessage="{branches, plural, one {# branch} other {# branches}} · {tags, plural, one {# tag} other {# tags}}"
            values={{ branches, tags }}
          />
        </span>
      </div>
      <RepositoryLine event={event} identifier={identifier} />
      {refs.length > 0 && (
        <div className="space-y-0.5">
          {refs.slice(0, REFS_SHOWN).map((ref) => (
            <div key={`${ref.type}:${ref.name}`} className="flex items-center gap-2 text-xs min-w-0">
              {ref.type === "branch"
                ? <GitBranch className="size-3 shrink-0 text-muted-foreground" />
                : <Tag className="size-3 shrink-0 text-muted-foreground" />}
              <code className="min-w-0 truncate font-mono">{ref.name}</code>
              {ref.name === head && ref.type === "branch" && (
                <span className="shrink-0 rounded-full bg-secondary px-1.5 text-3xs font-medium text-muted-foreground">HEAD</span>
              )}
              {ref.commit && <code className="ml-auto shrink-0 font-mono text-muted-foreground">{ref.commit}</code>}
            </div>
          ))}
          {refs.length > REFS_SHOWN && (
            <p className="text-2xs text-muted-foreground">
              <FormattedMessage
                id="gitEventCard.state.moreRefs"
                defaultMessage="and {count} more"
                values={{ count: refs.length - REFS_SHOWN }}
              />
            </p>
          )}
        </div>
      )}
    </div>
  );
}
