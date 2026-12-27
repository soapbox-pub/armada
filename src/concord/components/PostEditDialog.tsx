import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ForumTagList } from "@/concord/components/ForumTagList";
import { ForumTagPicker } from "@/concord/components/ForumTagPicker";
import { subjectTags } from "@/concord/lib/forum";
import { MAX_POST_TAGS, type ForumSettings, type ForumTag, type PostStateChange } from "@/concord/lib/forumState";
import { common, FormattedMessage, useIntl } from "@/i18n";

/** Change a post's title and tags. A poll's title is its question, which stays as voted on. */
export function PostEditDialog({ title, tags, poll, forum, manages, onSave, onClose }: {
  title: string;
  tags: readonly ForumTag[];
  poll: boolean;
  forum: ForumSettings;
  /** The reader manages the Forum's posts, so moderated tags are theirs to set. */
  manages: boolean;
  onSave: (change: PostStateChange) => Promise<void>;
  onClose: () => void;
}) {
  const intl = useIntl();
  // A member can't take a moderated tag off, so it stays out of what they pick.
  const kept = manages ? [] : tags.filter((tag) => tag.moderated);
  const offered = manages ? forum.tags : forum.tags.filter((tag) => !tag.moderated);
  const before = tags.filter((tag) => !kept.includes(tag)).map((tag) => tag.id);
  const [draft, setDraft] = useState(title);
  const [picked, setPicked] = useState<readonly string[]>(before);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    setSaving(true);
    try {
      const [[, named]] = subjectTags(draft);
      const retagged = picked.length !== before.length || picked.some((id) => !before.includes(id));
      if (retagged && forum.requireTag && picked.length + kept.length === 0) {
        throw new Error(intl.formatMessage({ id: "newPostPane.tagRequired", defaultMessage: "Pick a tag for your post." }));
      }
      const change: PostStateChange = {
        ...(!poll && named !== title ? { title: named } : {}),
        ...(retagged ? { tags: [...picked] } : {}),
      };
      if (Object.keys(change).length > 0) await onSave(change);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : intl.formatMessage({ id: "postEditDialog.failed", defaultMessage: "Couldn't change the post." }));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage id="postEditDialog.title" defaultMessage="Edit title and tags" />
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-1.5">
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={poll || saving}
              aria-label={intl.formatMessage({ id: "newPostPane.titleLabel", defaultMessage: "Post title" })}
            />
            {poll && (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage id="postEditDialog.pollTitle" defaultMessage="This title is the poll's question, so it can't be changed." />
              </p>
            )}
          </div>
          <ForumTagList tags={kept} />
          <ForumTagPicker tags={offered} picked={picked} onChange={setPicked} max={MAX_POST_TAGS - kept.length} />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
              <FormattedMessage {...common.cancel} />
            </Button>
            <Button type="submit" disabled={saving}>
              <FormattedMessage {...common.save} />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
