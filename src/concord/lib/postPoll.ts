/**
 * Polls as Concord carries them: a kind-1068 rumor, or, as Vector posts them in a
 * forum, a titled kind 9 with the poll's own tags, its title being the question. Such
 * a post's text ends in a note for apps that can't show the poll, which its
 * `poll_note` tag repeats so those that can leave it out.
 */

import { KIND_POLL } from "@/concord/lib/kinds";
import { isTitledPost, subjectOf } from "@/concord/lib/postTitle";
import { t } from "@/i18n/intl";
import { buildPollTags, parsePoll, type ParsedPoll, type PollOption, type PollType } from "@/lib/polls";

type Rumor = { kind: number; tags: string[][] };

/** Whether a titled post carries a poll: two options at least (Vector `Poll::from_tags`). */
export function isPollPost(msg: Rumor): boolean {
  return msg.tags.some((t) => t[0] === "option") && isTitledPost(msg) && parsePoll(msg).options.length >= 2;
}

/** The poll a message carries, its own or a titled post's. */
export function pollOf(msg: Rumor): ParsedPoll | undefined {
  return msg.kind === KIND_POLL || isPollPost(msg) ? parsePoll(msg) : undefined;
}

/** A message's text without the note a poll post ended it with; unchanged when it ends otherwise. */
export function withoutPollNote(msg: Rumor & { content: string }): string {
  const note = msg.tags.find((t) => t[0] === "poll_note")?.[1];
  if (!note || !msg.content.endsWith(note) || !isPollPost(msg)) return msg.content;
  return msg.content.slice(0, -note.length).trimEnd();
}

/**
 * A post's text and tags with a poll on it, its title being the question (Vector
 * `Poll::on_post`): the text ends in a note for apps that can't show the poll.
 */
export function pollOnPost(
  body: string,
  poll: { options: PollOption[]; pollType: PollType; durationDays: number },
): { content: string; tags: string[][] } {
  const note = t({ id: "postPoll.note", defaultMessage: "📊 This post has a poll. Open it in the latest version of Armada or Vector to vote." });
  const tags = buildPollTags("", poll.options, poll.pollType, poll.durationDays).filter(([name]) => name !== "alt");
  return { content: body ? `${body}\n\n${note}` : note, tags: [...tags, ["poll_note", note]] };
}

/** What a notification or one-line preview says of a message: a poll post with no words of its own says its question. */
export function previewContent(msg: Rumor & { content: string }): string {
  const text = withoutPollNote(msg);
  return text === "" && msg.content !== "" ? subjectOf(msg) ?? "" : text;
}
