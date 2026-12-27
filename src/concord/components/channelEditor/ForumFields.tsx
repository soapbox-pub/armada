import { Plus, ShieldCheck, X } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { GROUP_LABEL } from "@/concord/components/channelEditor/editorStyles";
import { MAX_FORUM_TAGS, newForumTag, validForumTag, type ForumSettings, type ForumTag } from "@/concord/lib/forumState";
import { FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

const DAY = 86_400;
/** The auto-lock choices, as Vector offers them. */
const AUTOLOCK_STEPS = [0, DAY, 3 * DAY, 7 * DAY, 30 * DAY];

function Pick({ label, value, onChange, disabled, children }: {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className={cn("block", GROUP_LABEL)}>{label}</label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>{children}</SelectContent>
      </Select>
    </div>
  );
}

/** A Forum's tags, how its feed opens, and when a quiet post locks. */
export function ForumFields({ value, onChange, disabled }: { value: ForumSettings; onChange: (value: ForumSettings) => void; disabled?: boolean }) {
  const intl = useIntl();
  const requireId = useId();
  const setTag = (id: string, change: Partial<ForumTag>) =>
    onChange({ ...value, tags: value.tags.map((tag) => (tag.id === id ? { ...tag, ...change } : tag)) });
  const steps = AUTOLOCK_STEPS.includes(value.autolockSecs) ? AUTOLOCK_STEPS : [...AUTOLOCK_STEPS, value.autolockSecs].sort((a, b) => a - b);
  const moderated = intl.formatMessage({ id: "forumFields.moderated", defaultMessage: "Only moderators can apply this tag" });
  return (
    <>
      <div className="space-y-1.5">
        <div className={GROUP_LABEL}>
          <FormattedMessage id="forumFields.tags" defaultMessage="Post tags" />
        </div>
        {value.tags.map((tag) => (
          <div key={tag.id} className="flex items-center gap-1.5">
            <Input
              value={tag.emoji ?? ""}
              onChange={(e) => setTag(tag.id, { emoji: e.target.value || undefined })}
              disabled={disabled}
              aria-label={intl.formatMessage({ id: "forumFields.tagEmoji", defaultMessage: "Tag emoji" })}
              placeholder="🏷️"
              className="w-14 shrink-0 text-center"
            />
            <Input
              value={tag.name}
              onChange={(e) => setTag(tag.id, { name: e.target.value })}
              disabled={disabled}
              aria-invalid={!validForumTag(tag) || undefined}
              aria-label={intl.formatMessage({ id: "forumFields.tagName", defaultMessage: "Tag name" })}
              placeholder={intl.formatMessage({ id: "forumFields.tagName", defaultMessage: "Tag name" })}
              className={cn("min-w-0 flex-1", tag.name && !validForumTag(tag) && "text-destructive")}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-pressed={tag.moderated}
              aria-label={moderated}
              title={moderated}
              disabled={disabled}
              onClick={() => setTag(tag.id, { moderated: !tag.moderated })}
              className={cn("shrink-0 touch:size-11", tag.moderated ? "bg-primary/15 text-primary hover:text-primary" : "text-muted-foreground")}
            >
              <ShieldCheck className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={intl.formatMessage({ id: "forumFields.removeTag", defaultMessage: "Remove tag" })}
              disabled={disabled}
              onClick={() => onChange({ ...value, tags: value.tags.filter((other) => other.id !== tag.id) })}
              className="shrink-0 text-muted-foreground touch:size-11"
            >
              <X className="size-4" />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="gap-1.5 clip-corner-lg touch:h-11"
          disabled={disabled || value.tags.length >= MAX_FORUM_TAGS}
          onClick={() => onChange({ ...value, tags: [...value.tags, newForumTag()] })}
        >
          <Plus className="size-4" />
          <FormattedMessage id="forumFields.addTag" defaultMessage="Add tag" />
        </Button>
      </div>
      {value.tags.length > 0 && (
        <label htmlFor={requireId} className={cn("flex min-h-11 cursor-pointer items-center gap-3", disabled && "opacity-50")}>
          <span className="min-w-0 flex-1 text-sm font-medium">
            <FormattedMessage id="forumFields.requireTag" defaultMessage="New posts need a tag" />
          </span>
          <Switch id={requireId} checked={value.requireTag} disabled={disabled} onCheckedChange={(requireTag) => onChange({ ...value, requireTag })} />
        </label>
      )}
      <Pick
        label={<FormattedMessage id="forumFields.layout" defaultMessage="Layout" />}
        value={value.layout}
        onChange={(layout) => onChange({ ...value, layout: layout === "gallery" ? "gallery" : "list" })}
        disabled={disabled}
      >
        <SelectItem value="list"><FormattedMessage id="forumFields.list" defaultMessage="List" /></SelectItem>
        <SelectItem value="gallery"><FormattedMessage id="forumFields.gallery" defaultMessage="Gallery" /></SelectItem>
      </Pick>
      <Pick
        label={<FormattedMessage id="forumFields.sort" defaultMessage="Sort posts by" />}
        value={value.sort}
        onChange={(sort) => onChange({ ...value, sort: sort === "newest" ? "newest" : "active" })}
        disabled={disabled}
      >
        <SelectItem value="active"><FormattedMessage id="forumFields.sortActive" defaultMessage="Latest activity" /></SelectItem>
        <SelectItem value="newest"><FormattedMessage id="forumFields.sortNewest" defaultMessage="Newest post" /></SelectItem>
      </Pick>
      <Pick
        label={<FormattedMessage id="forumFields.autolock" defaultMessage="Lock quiet posts after" />}
        value={String(value.autolockSecs)}
        onChange={(secs) => onChange({ ...value, autolockSecs: Number(secs) })}
        disabled={disabled}
      >
        {steps.map((secs) => (
          <SelectItem key={secs} value={String(secs)}>
            <FormattedMessage
              id="forumFields.autolockDays"
              defaultMessage="{days, plural, =0 {Never} one {# day} other {# days}}"
              values={{ days: secs === 0 ? 0 : Math.max(1, Math.round(secs / DAY)) }}
            />
          </SelectItem>
        ))}
      </Pick>
    </>
  );
}
