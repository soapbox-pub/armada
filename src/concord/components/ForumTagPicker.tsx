import type { ForumTag } from "@/concord/lib/forumState";
import { useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

/** A Forum's tags to pick from, at most `max`. */
export function ForumTagPicker({ tags, picked, onChange, max, className }: {
  tags: readonly ForumTag[];
  picked: readonly string[];
  onChange: (picked: string[]) => void;
  max: number;
  className?: string;
}) {
  const intl = useIntl();
  if (tags.length === 0) return null;
  return (
    <div role="group" aria-label={intl.formatMessage({ id: "newPostPane.tags", defaultMessage: "Tags" })} className={cn("flex flex-wrap gap-1.5", className)}>
      {tags.map((tag) => {
        const on = picked.includes(tag.id);
        return (
          <button
            key={tag.id}
            type="button"
            aria-pressed={on}
            disabled={!on && picked.length >= max}
            onClick={() => onChange(on ? picked.filter((id) => id !== tag.id) : [...picked, tag.id])}
            className={cn(
              "h-7 rounded-full px-3 text-xs font-medium transition-colors disabled:opacity-50 touch:h-11 touch:px-4",
              on ? "bg-primary/15 text-primary" : "bg-secondary text-muted-foreground hover:text-foreground",
            )}
          >
            {tag.emoji && <span className="mr-1" aria-hidden>{tag.emoji}</span>}
            {tag.name}
          </button>
        );
      })}
    </div>
  );
}
