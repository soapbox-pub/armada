import type { ForumTag } from "@/concord/lib/forumState";
import { cn } from "@/lib/utils";

/** A post's Forum tags, as quiet chips. */
export function ForumTagList({ tags, className }: { tags: readonly ForumTag[]; className?: string }) {
  if (tags.length === 0) return null;
  return (
    <span className={cn("flex flex-wrap gap-1", className)}>
      {tags.map((tag) => (
        <span key={tag.id} className="rounded-full bg-secondary px-2 py-0.5 text-2xs font-medium text-muted-foreground">
          {tag.emoji && <span className="mr-1" aria-hidden>{tag.emoji}</span>}
          {tag.name}
        </span>
      ))}
    </span>
  );
}
