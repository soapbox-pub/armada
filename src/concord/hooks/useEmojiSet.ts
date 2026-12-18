/**
 * A Community's Emoji Set (CORD-04 §11): the head's list, fetched, decrypted and
 * checked against its hash, and the edits that replace it.
 */

import { useNostr } from "@nostrify/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { citationFor, foldStoredControl, invalidateControl, publishEdition, useControlFold, withControlWrite } from "@/concord/hooks/useControlPlane";
import { buildEmojiSetEdition } from "@/concord/lib/control";
import { bytesToHex, emojiLocator } from "@/concord/lib/derive";
import { prepareEmojiImage } from "@/concord/lib/emojiImage";
import {
  EMOJI_LIST_MAX_BYTES,
  EMOJI_LIST_READ_MAX,
  EMOJI_SET_CAP,
  EMPTY_EMOJI_LIST,
  encodeEmojiList,
  encodeEmojiSetContent,
  isEmojiShortcode,
  parseEmojiList,
  parseEmojiSetContent,
  shortcodeFromName,
  uniqueShortcode,
  type EmojiEntry,
  type EmojiList,
  type EmojiMime,
} from "@/concord/lib/emojiSet";
import { decryptImageBytes, encryptImageBlob } from "@/concord/lib/image";
import { isAuthorized, Permissions } from "@/concord/lib/roles";
import type { Community, ImagePointer } from "@/concord/lib/types";
import { useBlossomServers } from "@/hooks/useBlossomServers";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useMediaPolicy } from "@/hooks/useMediaPolicy";
import { useUploadFile } from "@/hooks/useUploadFile";
import { t } from "@/i18n";
import type { MediaPolicy } from "@/lib/mediaPolicy";

export type EmojiSetState =
  | { status: "loading" }
  | { status: "ready"; list: EmojiList }
  /** The head names a list this device can't fetch, decrypt or verify: unknown, not empty. */
  | { status: "unavailable"; error: Error };

const NO_ENTRIES: readonly EmojiEntry[] = [];

/** How many picked files are encrypted and uploaded at once. */
const UPLOAD_CONCURRENCY = 4;

function listKey(hash: string | undefined) {
  return ["concord", "emoji-list", hash ?? null] as const;
}

/** The list a pointer names; Cache Storage holds this device's own copy, matched by hash. */
async function readEmojiList(pointer: ImagePointer, signal?: AbortSignal, servers?: readonly string[], policy?: MediaPolicy): Promise<EmojiList> {
  const { bytes } = await decryptImageBytes(pointer, signal, servers, policy, EMOJI_LIST_READ_MAX);
  return parseEmojiList(new TextDecoder().decode(bytes));
}

/** The Community's Emoji Set as this member reads it, and whether they may edit it. */
export function useEmojiSet(community: Community | undefined): {
  state: EmojiSetState;
  entries: readonly EmojiEntry[];
  canManage: boolean;
  retry: () => void;
} {
  const { user } = useCurrentUser();
  const { data: folded } = useControlFold(community);
  const servers = useBlossomServers();
  const policy = useMediaPolicy();
  const head = folded?.emojiSet;
  const pointer = useMemo(() => (head ? parseEmojiSetContent(head.content).set : undefined), [head]);

  const list = useQuery({
    queryKey: listKey(pointer?.hash),
    enabled: Boolean(pointer),
    staleTime: Infinity,
    retry: 2,
    queryFn: ({ signal }) => readEmojiList(pointer!, signal, servers, policy),
  });

  const canManage = Boolean(user && folded && isAuthorized(folded.roster, user.pubkey, folded.ownerHex, Permissions.MANAGE_EMOJI));
  let state: EmojiSetState;
  if (!folded) state = { status: "loading" };
  else if (!pointer) state = { status: "ready", list: EMPTY_EMOJI_LIST };
  else if (list.data) state = { status: "ready", list: list.data };
  else if (list.error) state = { status: "unavailable", error: list.error };
  else state = { status: "loading" };

  const refetch = list.refetch;
  const retry = useMemo(() => () => void refetch(), [refetch]);
  return { state, entries: state.status === "ready" ? state.list.entries : NO_ENTRIES, canManage, retry };
}

/** Run `work` over `items`, at most `limit` at a time, keeping their order. */
async function pooled<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  });
  await Promise.all(lanes);
  return out;
}

/** Edits to the Emoji Set, each a new edition naming a freshly uploaded list. */
export function useEmojiSetActions(community: Community | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const { data: folded } = useControlFold(community);
  const { mutateAsync: uploadFile } = useUploadFile();
  const servers = useBlossomServers();
  const policy = useMediaPolicy();

  const uploadEncrypted = async (blob: Blob): Promise<ImagePointer> => {
    const { ciphertext, key, nonce, hash } = await encryptImageBlob(blob);
    const tags = await uploadFile(new File([ciphertext], "emoji.enc", { type: "application/octet-stream" }));
    const url = tags[0]?.[1];
    if (!url) throw new Error(t({ id: "useEmojiSet.noUploadUrl", defaultMessage: "The media server didn't return a link." }));
    return { url, key, nonce, hash };
  };

  /**
   * Replace the list with `change` applied to the head's, folded and read fresh: an
   * edit is never built from a list this device couldn't read (CORD-04 §11), except
   * a start-over its user confirmed.
   */
  const edit = async (change: (list: EmojiList) => EmojiList, opts: { startOver?: boolean } = {}): Promise<void> => {
    if (!user || !community || !folded) throw new Error(t({ id: "useEmojiSet.notReady", defaultMessage: "Not ready." }));
    if (!isAuthorized(folded.roster, user.pubkey, folded.ownerHex, Permissions.MANAGE_EMOJI)) {
      throw new Error(t({ id: "useEmojiSet.noPermission", defaultMessage: "You don't have permission to manage this community's emoji." }));
    }
    const c = community;
    const u = user;
    const unreadable = () =>
      new Error(t({ id: "useEmojiSet.unreadable", defaultMessage: "Couldn't load this community's emoji, so nothing was changed. Try again in a moment." }));
    await withControlWrite(c.idHex, async () => {
      const now = await foldStoredControl(c).catch(() => folded);
      const eid = bytesToHex(emojiLocator(c.id));
      if (now.incomplete.includes(eid)) throw unreadable();
      const content = now.emojiSet ? parseEmojiSetContent(now.emojiSet.content) : { set: undefined, raw: {} };
      let current = EMPTY_EMOJI_LIST;
      if (content.set) {
        const pointer = content.set;
        let read: EmojiList | undefined;
        try {
          read = await queryClient.fetchQuery({
            queryKey: listKey(pointer.hash),
            staleTime: Infinity,
            queryFn: ({ signal }) => readEmojiList(pointer, signal, servers, policy),
          });
        } catch {
          if (!opts.startOver) throw unreadable();
        }
        if (read && opts.startOver) {
          throw new Error(t({ id: "useEmojiSet.readableAgain", defaultMessage: "The emoji list loaded after all, so nothing was changed." }));
        }
        if (read) current = read;
      }
      const next = change(current);
      let set: ImagePointer | undefined;
      if (next.entries.length > 0) {
        const bytes = new TextEncoder().encode(encodeEmojiList(next));
        if (bytes.length > EMOJI_LIST_MAX_BYTES) {
          throw new Error(t({ id: "useEmojiSet.listTooBig", defaultMessage: "The emoji list is too large to save." }));
        }
        set = await uploadEncrypted(new Blob([bytes], { type: "application/octet-stream" }));
        queryClient.setQueryData(listKey(set.hash), parseEmojiList(new TextDecoder().decode(bytes)));
      }
      const head = now.heads.get(eid);
      await publishEdition(
        nostr,
        c,
        u.signer,
        buildEmojiSetEdition(c.id, encodeEmojiSetContent(content.raw, set), {
          actorPubkey: u.pubkey,
          version: head ? head.version + 1n : 1n,
          prevHash: head?.hash,
          authority: citationFor(c, now, u.pubkey),
        }),
      );
    });
    invalidateControl(queryClient, c.idHex);
  };

  const add = useMutation<{ added: number; failed: Array<{ name: string; reason: string }> }, Error, File[]>({
    mutationFn: async (files) => {
      // Images go up before the write lock; their shortcodes settle against the fresh list inside it.
      const results = await pooled(files, UPLOAD_CONCURRENCY, async (file) => {
        try {
          const { blob, mime } = await prepareEmojiImage(file);
          const image = await uploadEncrypted(blob);
          return { ok: true as const, shortcode: shortcodeFromName(file.name), image, m: mime as EmojiMime };
        } catch (e) {
          return { ok: false as const, name: file.name, reason: e instanceof Error ? e.message : String(e) };
        }
      });
      const failed = results.flatMap((r) => (r.ok ? [] : [{ name: r.name, reason: r.reason }]));
      const ready = results.flatMap((r) => (r.ok ? [r] : []));
      if (ready.length === 0) throw new Error(failed[0]?.reason ?? t({ id: "useEmojiSet.nothingAdded", defaultMessage: "No emoji were added." }));
      let added = 0;
      await edit((list) => {
        const taken = new Set(list.entries.map((e) => e.shortcode));
        const entries = [...list.entries];
        for (const r of ready) {
          if (entries.length >= EMOJI_SET_CAP) break;
          const shortcode = uniqueShortcode(r.shortcode, taken);
          taken.add(shortcode);
          entries.push({ shortcode, image: r.image, m: r.m, raw: {} });
          added++;
        }
        if (added === 0) {
          throw new Error(t({ id: "useEmojiSet.full", defaultMessage: "This community already has {max} emoji. Remove some first." }, { max: EMOJI_SET_CAP }));
        }
        return { ...list, entries };
      });
      return { added, failed };
    },
  });

  const rename = useMutation<void, Error, { from: string; to: string }>({
    mutationFn: async ({ from, to }) => {
      if (!isEmojiShortcode(to)) {
        throw new Error(t({ id: "useEmojiSet.badShortcode", defaultMessage: "Use 1 to 32 letters, numbers, hyphens or underscores." }));
      }
      await edit((list) => {
        if (list.entries.some((e) => e.shortcode === to)) {
          throw new Error(t({ id: "useEmojiSet.shortcodeTaken", defaultMessage: ":{shortcode}: is already taken." }, { shortcode: to }));
        }
        if (!list.entries.some((e) => e.shortcode === from)) {
          throw new Error(t({ id: "useEmojiSet.gone", defaultMessage: "That emoji was removed by someone else." }));
        }
        return { ...list, entries: list.entries.map((e) => (e.shortcode === from ? { ...e, shortcode: to } : e)) };
      });
    },
  });

  // Removing an emoji never deletes its image: messages that showed it still need it.
  const remove = useMutation<void, Error, string>({
    mutationFn: (shortcode) => edit((list) => ({ ...list, entries: list.entries.filter((e) => e.shortcode !== shortcode) })),
  });

  const startOver = useMutation<void, Error, void>({
    mutationFn: () => edit(() => EMPTY_EMOJI_LIST, { startOver: true }),
  });

  return { add, rename, remove, startOver };
}
