/** Forum posts as Vector folds them (`community/forum.rs`), their polls, and who may comment. */
import { hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";

import { channelRules, commentGateIn } from "@/concord/lib/channelJudges";
import { foldTimeline, type OpenedChat } from "@/concord/lib/chat";
import { foldControlState } from "@/concord/lib/control";
import { foldPost, forumSettings, mayCommentIn, newForumTag, parsePostState, validForumTag, withForumSettings, type ForumRules } from "@/concord/lib/forumState";
import { KIND_COMMENT, KIND_EDIT, KIND_MESSAGE, KIND_POLL_VOTE, KIND_POST_STATE } from "@/concord/lib/kinds";
import { pollOf, pollOnPost, previewContent, withoutPollNote } from "@/concord/lib/postPoll";
import { subjectOf } from "@/concord/lib/postTitle";
import { Permissions } from "@/concord/lib/roles";
import { overwriteLocator, overwriteToJSON } from "@/concord/lib/roster";
import { maySendKind } from "@/concord/lib/writerRights";
import { hexKey, rankedCommunity } from "@/test/concordEditions";

const T0 = 1_700_000_000_000;
const [RED, MOD] = ["0000000a", "0000000b"];
const TAGS = [{ id: RED, name: "Red" }, { id: MOD, name: "Official", moderated: true }];

const rules = (over: Partial<ForumRules> = {}, autolock = 0): ForumRules => ({
  settings: forumSettings({ name: "f", private: false, forum_tags: TAGS, forum_autolock_secs: autolock }),
  manages: (pk) => pk === "mod",
  mayComment: (pk) => pk !== "mute",
  ...over,
});
const post = { author: "ana", ms: T0, title: "Hi", tags: [RED, MOD], poll: false };
const state = (id: string, author: string, ms: number, change: object) => ({ id, author, ms, change });
const comment = (id: string, author: string, ms: number, writer = false) => ({ id, author, ms, writer });

describe("foldPost", () => {
  it("takes title and tags from the author or a manager, moderated tags and locks from a manager alone", () => {
    expect(foldPost(rules(), post, [], [], T0).tags.map((t) => t.id)).toEqual([RED]);
    const states = [
      state("1", "ana", T0 + 1, { title: "Mine", tags: [MOD], locked: true }),
      state("2", "eve", T0 + 2, { title: "Eve's" }),
    ];
    expect(foldPost(rules(), post, states, [], T0 + 9)).toMatchObject({ title: "Mine", tags: [], locked: false });
    const view = foldPost(rules(), post, [...states, state("3", "mod", T0 + 3, { tags: [MOD], locked: true }), state("4", "ana", T0 + 4, { tags: [RED] })], [], T0 + 9);
    expect(view.tags.map((t) => t.id)).toEqual([MOD, RED]);
    expect(view).toMatchObject({ locked: true, lockedBy: "mod" });
  });

  it("hides a comment after the lock but a manager's, and shows them again from a reopening", () => {
    const locks = [state("1", "mod", T0 + 10, { locked: true }), state("2", "mod", T0 + 30, { locked: false })];
    const comments = [comment("a", "eve", T0 + 5), comment("b", "eve", T0 + 20), comment("c", "mod", T0 + 21), comment("d", "eve", T0 + 40), comment("e", "mute", T0 + 41), comment("f", "mute", T0 + 42, true)];
    const view = foldPost(rules(), post, locks, comments, T0 + 50);
    expect([...view.hidden]).toEqual(["b", "e"]);
    expect(view.locked).toBe(false);
  });

  it("locks a post gone quiet, counting shown comments as activity", () => {
    const quiet = rules({}, 60);
    expect(foldPost(quiet, post, [], [], T0 + 60_000).locked).toBe(false);
    expect(foldPost(quiet, post, [], [], T0 + 60_001).locked).toBe(true);
    const view = foldPost(quiet, post, [], [comment("a", "eve", T0 + 50_000), comment("b", "eve", T0 + 200_000)], T0 + 100_000);
    expect([...view.hidden]).toEqual(["b"]);
    expect(view.locked).toBe(false);
  });

  it("judges what shares a millisecond the same way everywhere", () => {
    // Comments go by id and before a lock; the lower id of two locks stands.
    const same = [comment("b", "eve", T0 + 61_000), comment("a", "mod", T0 + 61_000)];
    expect([...foldPost(rules({}, 60), post, [state("1", "mod", T0 + 61_000, { locked: true })], same, T0 + 61_000).hidden]).toEqual([]);
    const tied = [state("1", "mod", T0 + 5, { locked: false }), state("2", "mod", T0 + 5, { locked: true })];
    expect(foldPost(rules(), post, tied, [], T0 + 9).locked).toBe(false);
  });

  it("keeps a poll's question", () => {
    expect(foldPost(rules(), { ...post, poll: true }, [state("1", "mod", T0 + 1, { title: "Else" })], [], T0 + 2).title).toBe("Hi");
  });
});

it("reads each field of a state on its own", () => {
  expect(parsePostState('{"title":" ","tags":["zz","0000000a"],"locked":"yes"}')).toEqual({ tags: [RED] });
  expect(parsePostState('{"locked":1}')).toBeUndefined();
  expect(parsePostState("nope")).toBeUndefined();
});

const pollTags = [["subject", "Lunch?"], ["option", "a", "A"], ["option", "b", "B"], ["polltype", "singlechoice"], ["poll_note", "See the poll"]];

it("reads a poll off a titled post and leaves its note out", () => {
  const p = { kind: 9, tags: pollTags, content: "Where to?\n\nSee the poll" };
  expect(pollOf(p)?.options.map((o) => o.label)).toEqual(["A", "B"]);
  expect(withoutPollNote(p)).toBe("Where to?");
  expect(previewContent({ ...p, content: "See the poll" })).toBe("Lunch?");
  expect(pollOf({ kind: 9, tags: pollTags.slice(1) })).toBeUndefined();
});

it("writes a poll on a post that reads back whole, its body optional", () => {
  const draft = { options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], pollType: "multiplechoice" as const, durationDays: 0 };
  const written = (body: string) => {
    const { content, tags } = pollOnPost(body, draft);
    return { kind: 9, content, tags: [["subject", "Lunch?"], ...tags] };
  };
  expect(pollOf(written("Where to?"))).toMatchObject({ options: draft.options, pollType: "multiplechoice" });
  expect(withoutPollNote(written("Where to?"))).toBe("Where to?");
  expect(withoutPollNote(written(""))).toBe("");
});

it("writes a Forum's settings as they read back, leaving defaults and other fields alone", () => {
  const meta = { name: "f", private: false, custom: { x: 1 } };
  expect(withForumSettings(meta, forumSettings(undefined))).toEqual(meta);
  const settings = { ...forumSettings({ ...meta, forum_tags: TAGS }), requireTag: true, sort: "newest" as const, layout: "gallery" as const, autolockSecs: 86_400 };
  const written = withForumSettings(meta, settings);
  expect(forumSettings(written)).toEqual(settings);
  expect(withForumSettings(written, forumSettings(undefined))).toEqual(meta);
  expect(validForumTag(newForumTag())).toBe(false);
  expect(validForumTag({ ...newForumTag(), name: "Idea" })).toBe(true);
});

describe("in a Channel", () => {
  /** A Forum where `@everyone`, or one `member`, is denied `deny`. */
  function forum(deny: bigint, member?: string) {
    const { c, base, admin } = rankedCommunity(Permissions.MANAGE_CHANNELS);
    const id = hexKey();
    const o = { scope: id, target: member ? { kind: "member" as const, id: member } : { kind: "everyone" as const }, allow: 0n, deny };
    const folded = foldControlState([
      ...base,
      c.edition({ vsk: "2", eid: hexToBytes(id), author: c.owner, content: { name: "f", private: false, view: "forum", forum_tags: TAGS } }),
      c.edition({ vsk: "14", eid: overwriteLocator(c.id, o), author: c.owner, content: overwriteToJSON(o) }),
    ], c.id, c.owner);
    let n = 0;
    const row = (author: string, kind: number, content: string, tags: string[][] = []): OpenedChat => {
      const ms = T0 + ++n * 1000;
      return { rumorId: n.toString(16).padStart(64, "0"), author, kind, content, tags: [["channel", id], ...tags], ms, createdAt: ms / 1000, channelIdHex: id, epoch: 0n };
    };
    return { c, admin, id, folded, row, fold: (rows: OpenedChat[]) => foldTimeline(rows, undefined, channelRules(folded, id, c.id, new Map(), undefined, T0 + 99_000)) };
  }

  it("applies a lock, a retitle and votes, and takes no edit to a poll post", () => {
    const { c, row, fold } = forum(0n);
    const [ana, eve] = [hexKey(), hexKey()];
    const root = row(ana, KIND_MESSAGE, "See the poll", pollTags);
    const plain = row(ana, KIND_MESSAGE, "body", [["subject", "Old"]]);
    const on = (id: string) => [["E", id], ["K", "9"], ["e", id], ["k", "9"]];
    const early = row(eve, KIND_COMMENT, "first", on(plain.rumorId));
    const lock = row(c.owner, KIND_POST_STATE, '{"title":"New","locked":true}', [["e", plain.rumorId], ["k", "9"]]);
    const late = row(eve, KIND_COMMENT, "late", on(plain.rumorId));
    const vote = row(eve, KIND_POLL_VOTE, "", [["e", root.rumorId], ["response", "a"]]);
    const edit = row(ana, KIND_EDIT, "changed", [["e", root.rumorId]]);
    const folded = fold([root, plain, early, lock, late, vote, edit]);
    const byId = new Map(folded.messages.map((m) => [m.rumorId, m]));
    expect(byId.get(root.rumorId)?.content).toBe("See the poll");
    expect(subjectOf(byId.get(plain.rumorId)!)).toBe("New");
    expect(folded.posts.get(plain.rumorId)?.locked).toBe(true);
    expect(byId.has(early.rumorId)).toBe(true);
    expect(byId.has(late.rumorId)).toBe(false);
    expect(byId.has(lock.rumorId)).toBe(false);
    expect(folded.pollVotes.get(root.rumorId)).toHaveLength(1);
  });

  it("lets a member who can't post comment, and tells the notifiers", () => {
    const eve = hexKey();
    const { id, folded, row, fold, c } = forum(Permissions.SEND_MESSAGES, eve);
    expect(maySendKind(folded, eve, id, KIND_COMMENT)).toBe(true);
    expect(maySendKind(folded, eve, id, KIND_MESSAGE)).toBe(false);
    const root = row(c.owner, KIND_MESSAGE, "body", [["subject", "News"]]);
    const said = row(eve, KIND_COMMENT, "nice", [["E", root.rumorId], ["e", root.rumorId]]);
    const timeline = fold([root, said]);
    expect(timeline.messages.map((m) => m.rumorId)).toContain(said.rumorId);
    expect(timeline.ruled.has(said.rumorId)).toBe(false);
    expect(commentGateIn(folded, id)).toEqual({ commentDenied: [] });
  });

  it("lets only managers comment where nobody else may", () => {
    const { c, admin, id, folded } = forum(Permissions.SEND_IN_THREADS);
    expect(mayCommentIn(folded, hexKey(), id)).toBe(false);
    expect(mayCommentIn(folded, admin, id)).toBe(true);
    expect(commentGateIn(folded, id)).toEqual({ commenters: [c.owner, admin].sort() });
  });
});
