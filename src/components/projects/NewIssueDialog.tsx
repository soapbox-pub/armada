import { CircleDot, Loader2, Paperclip, Plus, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ChromeDialogContent, ChromeDialogHeader, Dialog, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useGitAttachmentUploads } from "@/hooks/useGitAttachmentUploads";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t, useIntl } from "@/i18n";
import { MAX_GIT_LABELS, MAX_GIT_LABEL_LENGTH, normalizeGitLabels } from "@/lib/gitActivity";
import { cn } from "@/lib/utils";

import { labelSuggestions, type ProjectRepo, type ProjectWorkItem } from "@/components/projects/projectData";

export function NewIssueDialog({ repos, items, onCreate }: {
  repos: ProjectRepo[];
  /** Existing work items, mined for the repository's own label vocabulary. */
  items: ProjectWorkItem[];
  onCreate: (repoCoord: string, subject: string, body: string, media?: readonly string[][], labels?: readonly string[]) => Promise<unknown>;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [repoCoord, setRepoCoord] = useState<string | undefined>(undefined);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [labels, setLabels] = useState<string[]>([]);
  const [labelDraft, setLabelDraft] = useState("");
  const [addingLabel, setAddingLabel] = useState(false);
  const [sending, setSending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const appendUrl = useCallback((url: string) => {
    setBody((prev) => (prev.trim() ? `${prev.trimEnd()}\n${url}\n` : `${url}\n`));
  }, []);
  const { attach, isUploading, mediaFor } = useGitAttachmentUploads(appendUrl);

  const selected = repoCoord ?? repos[0]?.coord;
  const suggestions = useMemo(() => labelSuggestions(items, selected), [items, selected]);
  const toggleLabel = useCallback((label: string) => {
    setLabels((current) => current.includes(label)
      ? current.filter((value) => value !== label)
      : normalizeGitLabels([...current, label]));
  }, []);
  const commitLabelDraft = useCallback(() => {
    const [added] = normalizeGitLabels([labelDraft]);
    if (added) setLabels((current) => (current.includes(added) ? current : normalizeGitLabels([...current, added])));
    setLabelDraft("");
    setAddingLabel(false);
  }, [labelDraft]);
  const cancelLabelDraft = useCallback(() => {
    setLabelDraft("");
    setAddingLabel(false);
  }, []);
  if (repos.length === 0) return null;

  const submit = () => {
    if (!selected || !subject.trim() || sending || isUploading) return;
    setSending(true);
    const trimmedBody = body.trim();
    // A typed but uncommitted label still counts.
    const finalLabels = normalizeGitLabels([...labels, labelDraft]);
    onCreate(selected, subject.trim(), trimmedBody, mediaFor(trimmedBody), finalLabels)
      .then(() => {
        toast({ title: t({ id: "newIssueDialog.issueOpened", defaultMessage: "Issue opened" }) });
        setOpen(false);
        setRepoCoord(undefined);
        setSubject("");
        setBody("");
        setLabels([]);
        setLabelDraft("");
        setAddingLabel(false);
      })
      .catch((error) => toast({
        title: t({ id: "newIssueDialog.openFailed", defaultMessage: "Couldn't open issue" }),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }))
      .finally(() => setSending(false));
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" className="h-8 shrink-0 clip-corner-lg">
          <Plus className="mr-1.5 size-3.5" />
          <FormattedMessage id="newIssueDialog.newIssueButton" defaultMessage="New issue" />
        </Button>
      </DialogTrigger>
      <ChromeDialogContent
        title={intl.formatMessage({ id: "newIssueDialog.title", defaultMessage: "New issue" })}
        onEscapeKeyDown={(event) => {
          if (!addingLabel) return;
          event.preventDefault();
          cancelLabelDraft();
        }}
      >
        <ChromeDialogHeader icon={CircleDot} title={intl.formatMessage({ id: "newIssueDialog.heading", defaultMessage: "new issue" })} />
        <div className="mt-6 space-y-3">
          {repos.length > 1 && (
            <Select value={selected} onValueChange={setRepoCoord}>
              <SelectTrigger aria-label={intl.formatMessage({ id: "newIssueDialog.repository", defaultMessage: "Repository" })}>
                <SelectValue placeholder={intl.formatMessage({ id: "newIssueDialog.repository", defaultMessage: "Repository" })} />
              </SelectTrigger>
              <SelectContent>
                {repos.map((repo) => (
                  <SelectItem key={repo.coord} value={repo.coord}>{repo.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder={intl.formatMessage({ id: "newIssueDialog.titlePlaceholder", defaultMessage: "Title" })}
            autoFocus
          />
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={intl.formatMessage({ id: "newIssueDialog.bodyPlaceholder", defaultMessage: "Describe the issue (optional)" })}
            rows={5}
            className="resize-none text-sm"
          />

          <div className="min-w-0 space-y-1.5">
            <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
              {suggestions.map((label) => {
                const active = labels.includes(label);
                return (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={active}
                    disabled={sending || (!active && labels.length >= MAX_GIT_LABELS)}
                    onClick={() => toggleLabel(label)}
                    className={cn(
                      "inline-flex items-center justify-center clip-corner px-2 py-0.5 text-2xs touch:min-h-11 touch:min-w-11 touch:px-3 touch:text-xs transition-colors disabled:opacity-40",
                      active
                        ? "bg-primary/10 text-primary"
                        : "bg-secondary text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
              {labels.filter((label) => !suggestions.includes(label)).map((label) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed
                  disabled={sending}
                  onClick={() => toggleLabel(label)}
                  className="flex items-center gap-1 clip-corner bg-primary/10 px-2 py-0.5 text-2xs touch:min-h-11 touch:px-3 touch:text-xs text-primary"
                >
                  {label}
                  <X className="size-2.5" />
                </button>
              ))}

              {addingLabel ? (
                <input
                  autoFocus
                  value={labelDraft}
                  size={Math.max(labelDraft.length + 1, 10)}
                  maxLength={MAX_GIT_LABEL_LENGTH}
                  aria-label={intl.formatMessage({ id: "newIssueDialog.newLabel", defaultMessage: "New label" })}
                  placeholder={intl.formatMessage({ id: "newIssueDialog.newLabelPlaceholder", defaultMessage: "new label" })}
                  disabled={sending}
                  onChange={(e) => setLabelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    // Escape is handled by the dialog's onEscapeKeyDown (Radix listens at the document).
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      if (labelDraft.trim()) commitLabelDraft();
                      else cancelLabelDraft();
                      return;
                    }
                    if ((e.key === "Backspace" || e.key === "Delete") && !labelDraft) {
                      e.preventDefault();
                      cancelLabelDraft();
                    }
                  }}
                  onBlur={commitLabelDraft}
                  className="min-w-0 clip-corner bg-secondary px-2 py-0.5 text-2xs touch:min-h-11 touch:px-3 touch:text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus-visible:ring-1 focus-visible:ring-ring"
                />
              ) : labels.length < MAX_GIT_LABELS && (
                <button
                  type="button"
                  aria-label={intl.formatMessage({ id: "newIssueDialog.addLabel", defaultMessage: "Add a label" })}
                  disabled={sending}
                  onClick={() => setAddingLabel(true)}
                  className="flex items-center justify-center clip-corner bg-secondary px-2 py-0.5 touch:min-h-11 touch:min-w-11 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                >
                  <Plus className="size-3" />
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <p className="min-w-0 truncate text-3xs text-muted-foreground">
              <FormattedMessage id="newIssueDialog.publicNotice" defaultMessage="Public: issues are visible outside this community." />
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
            <input
              ref={fileInput}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                void attach(e.target.files);
                e.target.value = "";
              }}
            />
            <Button
              variant="ghost"
              size="icon"
              className="size-8 touch:size-11 text-muted-foreground"
              aria-label={intl.formatMessage({ id: "newIssueDialog.attachFiles", defaultMessage: "Attach files" })}
              disabled={isUploading}
              onClick={() => fileInput.current?.click()}
            >
              {isUploading ? <Loader2 className="size-4 animate-spin" /> : <Paperclip className="size-4" />}
            </Button>
            <Button size="sm" className="clip-corner-lg" disabled={sending || isUploading || !subject.trim()} onClick={submit}>
              {sending ? <Loader2 className="size-4 animate-spin" /> : <FormattedMessage id="newIssueDialog.openIssue" defaultMessage="Open issue" />}
            </Button>
            </div>
          </div>
        </div>
      </ChromeDialogContent>
    </Dialog>
  );
}
