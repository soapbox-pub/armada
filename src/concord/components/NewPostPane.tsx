import { ArrowLeft, BarChart3 } from "lucide-react";
import { type ReactNode, useCallback, useContext, useRef, useState } from "react";

import { ChatComposer } from "@/components/chat/ChatComposer";
import { emptyPoll, filledOptions, PollFields, pollReady, type PollFieldsValue } from "@/components/chat/PollFields";
import { Button } from "@/components/ui/button";
import { ComposerBoundsProvider } from "@/contexts/ComposerBoundsContext";
import { PaneCoveredContext } from "@/contexts/PaneCoveredContext";
import { useAndroidBack } from "@/hooks/useAndroidBack";
import { ForumTagPicker } from "@/concord/components/ForumTagPicker";
import { MAX_POST_TAGS, type ForumTag } from "@/concord/lib/forumState";
import { pollOnPost } from "@/concord/lib/postPoll";
import { SUBJECT_MAX_BYTES, subjectBytes } from "@/concord/lib/forum";
import { cn } from "@/lib/utils";
import { FormattedMessage, t, useIntl } from "@/i18n";

const NO_TAGS: readonly ForumTag[] = [];

/**
 * Write a forum post in-pane: a Concord one (CORD-03 §3, a kind 9 with a `subject`),
 * or with `threads` a NIP-29 group's NIP-7D thread. `onSubmit` builds the event.
 */
export function NewPostPane({
  channelName,
  destination,
  groupId,
  threads = false,
  forumTags = NO_TAGS,
  requireTag = false,
  relayUrl = "dm",
  mentionPubkeys,
  canMentionEveryone,
  mentionRoles,
  conversationRelays,
  canSend,
  disappearingTimer,
  onSubmit,
  onCancel,
  className,
}: {
  channelName: string;
  /** Stands in for the "New thread in #channel" line where the writer picks the channel. */
  destination?: ReactNode;
  groupId: string;
  /** Word it as a thread, for a NIP-29 group: plaintext, so no text effects or sealed attachments. */
  threads?: boolean;
  /** The tags this writer may put on the post, and whether the Forum asks for one. */
  forumTags?: readonly ForumTag[];
  requireTag?: boolean;
  /** The group's host relay (NIP-29). */
  relayUrl?: string;
  mentionPubkeys?: string[];
  canMentionEveryone?: boolean;
  mentionRoles?: readonly { id: string; name: string }[];
  conversationRelays?: string[];
  canSend?: () => string | null;
  /** See ChatComposer's. */
  disappearingTimer?: () => Promise<number>;
  onSubmit: (title: string, content: string, tags: string[][]) => Promise<void>;
  onCancel: () => void;
  className?: string;
}) {
  const intl = useIntl();
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<readonly string[]>([]);
  /** A poll on the post, whose title is its question; null for none. */
  const [poll, setPoll] = useState<PollFieldsValue | null>(null);
  const pollUnready = poll !== null && !pollReady(poll);
  const tagMissing = requireTag && forumTags.length > 0 && picked.length === 0;
  const [error, setError] = useState<string | null>(null);
  const composerBoundsRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // Mounted after the swipe-reveal's handler, so back returns to the feed first;
  // not while the pane is swiped aside, when back belongs to the list.
  const covered = useContext(PaneCoveredContext);
  useAndroidBack(() => {
    onCancel();
    return true;
  }, !covered);

  const bytes = subjectBytes(title);
  const over = bytes > SUBJECT_MAX_BYTES;
  const remaining = SUBJECT_MAX_BYTES - bytes;

  // Block send on a missing title, or the feed would never list it.
  const gate = useCallback((): string | null => {
    if (!title.trim() && threads) return t({ id: "newPostPane.threadTitleRequired", defaultMessage: "Give your thread a title first." });
    if (!title.trim()) return t({ id: "newPostPane.titleRequired", defaultMessage: "Give your post a title first." });
    if (over) {
      return t(
        { id: "newPostPane.titleTooLong", defaultMessage: "Titles are limited to {max} bytes." },
        { max: SUBJECT_MAX_BYTES },
      );
    }
    if (tagMissing) return t({ id: "newPostPane.tagRequired", defaultMessage: "Pick a tag for your post." });
    if (pollUnready) return t({ id: "newPostPane.pollOptions", defaultMessage: "Give your poll at least two options." });
    return canSend?.() ?? null;
  }, [title, over, tagMissing, pollUnready, canSend, threads]);

  const submit = useCallback(
    async (content: string, tags: string[][]) => {
      setError(null);
      try {
        // The handler's `subjectTags` is the single canonical fold/validate step.
        const voted = poll ? pollOnPost(content, { ...poll, options: filledOptions(poll) }) : { content, tags: [] };
        await onSubmit(title, voted.content, [...picked.map((id) => ["t", id]), ...voted.tags, ...tags]);
      } catch (e) {
        setError(e instanceof Error ? e.message : threads
          ? t({ id: "newPostPane.threadPublishFailed", defaultMessage: "Couldn't publish the thread." })
          : t({ id: "newPostPane.publishFailed", defaultMessage: "Couldn't publish the post." }));
        throw e; // the composer keeps the draft
      }
    },
    [title, picked, poll, onSubmit, threads],
  );

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-stable">
        <div className="mx-auto w-full max-w-2xl px-3 pb-6 pt-3 sm:px-4">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 mb-2 gap-1.5 text-muted-foreground hover:text-foreground touch:h-11"
            onClick={onCancel}
          >
            <ArrowLeft className="size-4" />
            {threads
              ? <FormattedMessage id="newPostPane.allThreads" defaultMessage="All threads" />
              : <FormattedMessage id="newPostPane.allPosts" defaultMessage="All posts" />}
          </Button>

          {destination || <p className="mb-1 text-xs font-medium text-muted-foreground">
            {threads ? (
              <FormattedMessage
                id="newPostPane.threadHeading"
                defaultMessage="New thread in #{channel}"
                values={{ channel: channelName }}
              />
            ) : (
              <FormattedMessage
                id="newPostPane.heading"
                defaultMessage="New post in #{channel}"
                values={{ channel: channelName }}
              />
            )}
          </p>}
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={intl.formatMessage({ id: "newPostPane.titlePlaceholder", defaultMessage: "Title" })}
            aria-label={threads
                  ? intl.formatMessage({ id: "newPostPane.threadTitleLabel", defaultMessage: "Thread title" })
                  : intl.formatMessage({ id: "newPostPane.titleLabel", defaultMessage: "Post title" })}
            aria-invalid={over || undefined}
            autoFocus
            className={cn(
              "w-full bg-transparent text-2xl font-semibold leading-tight text-foreground outline-none placeholder:text-muted-foreground/50",
              over && "text-destructive",
            )}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                bodyRef.current?.querySelector("textarea")?.focus();
              }
            }}
          />
          {(over || remaining < 40) && (
            <p className={cn("mt-1 text-xs tabular-nums text-muted-foreground", over && "text-destructive")}>
              <FormattedMessage id="newPostPane.remaining" defaultMessage="{count} left" values={{ count: remaining }} />
            </p>
          )}

          <ForumTagPicker tags={forumTags} picked={picked} onChange={setPicked} max={MAX_POST_TAGS} className="mt-3" />
          {!threads && (poll ? (
            <PollFields value={poll} onChange={setPoll} onClose={() => setPoll(null)} />
          ) : (
            <Button variant="secondary" size="sm" className="mt-3 gap-1.5 clip-corner-lg touch:h-11" onClick={() => setPoll(emptyPoll())}>
              <BarChart3 className="size-4" />
              <FormattedMessage id="newPostPane.addPoll" defaultMessage="Add a poll" />
            </Button>
          ))}

          <div ref={bodyRef} className="mt-4">
            <ComposerBoundsProvider value={composerBoundsRef}>
              <ChatComposer
                relayUrl={relayUrl}
                textEffects={!threads}
                groupId={groupId}
                messages={[]}
                layout="document"
                submitLabel={intl.formatMessage({ id: "newPostPane.submit", defaultMessage: "Post" })}
                mentionPubkeys={mentionPubkeys}
                canMentionEveryone={canMentionEveryone}
                mentionRoles={mentionRoles}
                conversationRelays={conversationRelays}
                placeholder={threads
                  ? intl.formatMessage({ id: "newPostPane.threadBodyPlaceholder", defaultMessage: "Start the conversation" })
                  : intl.formatMessage({ id: "newPostPane.bodyPlaceholder", defaultMessage: "Write your post" })}
                draftScope={`post:${groupId}`}
                encryptAttachments={!threads}
                disappearingTimer={disappearingTimer}
                pollsEnabled={false}
                allowEmpty={poll !== null}
                canSend={gate}
                sendOverride={submit}
              />
            </ComposerBoundsProvider>
          </div>
          {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
        </div>
      </div>
    </div>
  );
}
