import { BarChart3, ChevronDown, Clock, EyeOff, Flame, ImageOff, LayoutGrid, List, Loader2, Lock, MessageSquareText, MessagesSquare, Pin, Plus } from "lucide-react";
import { TimeAgo } from "@/components/TimeAgo";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BlurhashCanvas } from "@/components/BlurhashCanvas";
import { DisplayName } from "@/components/DisplayName";
import { HeldMedia } from "@/components/chat/HeldMedia";
import { revealMessageMedia, useAuthorBlocked, useMediaHeld, useMediaUrlHold, useMessageRevealed } from "@/components/chat/mediaHold";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { PillTabs, type PillTab } from "@/components/ui/pill-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { UserAvatar } from "@/components/UserAvatar";
import { useMediaWithFallback } from "@/hooks/useMediaWithFallback";
import { ForumPostMenu } from "@/concord/components/ForumPostMenu";
import { ForumTagList } from "@/concord/components/ForumTagList";
import { isPollPost, pollOf } from "@/concord/lib/postPoll";
import { forumImages, postExcerpt, type ForumImage, type ForumLayout, type ForumPost, type ForumSort } from "@/concord/lib/forum";
import { common, defineMessages, FormattedMessage, useIntl } from "@/i18n";
import { fullDateTime, shortTimeAgoPhrase } from "@/lib/formatTime";
import { mediaHost } from "@/lib/mediaPolicy";
import { cn } from "@/lib/utils";

import type { ChatMsg } from "@/components/chat/transport";
import type { ReactNode } from "react";
import { LIST_CARD } from "@/components/ui/list-card";

/** Pages the sentinel auto-loads before handing over to its button. */
const MAX_AUTO_PAGES = 8;

const sortLabels = defineMessages({
  active: { id: "forumFeed.sort.active", defaultMessage: "Active" },
  newest: { id: "forumFeed.sort.newest", defaultMessage: "Newest" },
});

function ParticipantStack({ pubkeys }: { pubkeys: readonly string[] }) {
  const shown = pubkeys.slice(0, 3);
  if (shown.length === 0) return null;
  return (
    <span className="hidden sm:flex -space-x-1.5" aria-hidden>
      {shown.map((pk) => (
        <UserAvatar key={pk} pubkey={pk} className="size-5 ring-2 ring-chrome" fallbackClassName="text-xs" frame={false} />
      ))}
    </span>
  );
}

interface PostItemProps {
  post: ForumPost;
  /** Where the post lives, when the list spans several channels. */
  label?: string;
  threads: boolean;
  isNew: boolean;
  onOpen: (post: ForumPost) => void;
  /** Set when the reader may lock and unlock posts. */
  onLock?: (post: ChatMsg, locked: boolean) => void;
  /** Set when the reader may change this post's title or tags. */
  onEdit?: (post: ChatMsg) => void;
  /** Set when the reader may delete this post (their own, or as a moderator). */
  onRequestDelete?: (post: ForumPost) => void;
}

/** A post's images. Like a chat gallery, one held image holds them all. */
function usePostImages(root: ChatMsg) {
  const images = useMemo(() => forumImages(root), [root]);
  const revealed = useMessageRevealed(root.id);
  const senderHeld = useMediaHeld(root.pubkey) && !revealed;
  const blocked = useAuthorBlocked(root.pubkey);
  const holds = useMediaUrlHold(root.pubkey, root.id);
  const heldImage = images.find((image) => holds(image.url));
  const { id } = root;
  const onLoad = useCallback(() => revealMessageMedia(id), [id]);
  return {
    images,
    held: heldImage && {
      count: images.length,
      host: senderHeld ? undefined : mediaHost(heldImage.url) ?? heldImage.url,
      blocked,
      onLoad,
    },
  };
}

/** Over the row or card rather than in it, so its button isn't nested in theirs. */
function PostItemMenu({ post, threads, onOpen, onLock, onEdit, onRequestDelete, className }: Omit<PostItemProps, "isNew" | "label"> & { className?: string }) {
  return (
    <ForumPostMenu
      threads={threads}
      locked={post.locked}
      onOpen={() => onOpen(post)}
      onLock={onLock && ((locked) => onLock(post.root, locked))}
      onEdit={onEdit && (() => onEdit(post.root))}
      onDelete={onRequestDelete && (() => onRequestDelete(post))}
      className={cn("absolute opacity-0 group-hover/post:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 touch:opacity-100", className)}
    />
  );
}

/** What a post is marked with beside its title. */
function PostMarks({ post }: { post: ForumPost }) {
  const intl = useIntl();
  return (
    <>
      {isPollPost(post.root) && <BarChart3 className="size-3.5 shrink-0 text-muted-foreground" aria-label={intl.formatMessage({ id: "pollView.poll", defaultMessage: "Poll" })} />}
      {post.locked && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label={intl.formatMessage({ id: "forumFeed.locked", defaultMessage: "Locked" })} />}
    </>
  );
}

function NewDot() {
  const intl = useIntl();
  return <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label={intl.formatMessage({ id: "forumFeed.newActivity", defaultMessage: "New activity" })} />;
}

function CommentCount({ post, isNew }: { post: ForumPost; isNew: boolean }) {
  return (
    <span
      className={cn(
        "flex items-center gap-1 text-xs tabular-nums",
        isNew ? "font-medium text-primary" : "text-muted-foreground",
      )}
    >
      <MessagesSquare className="size-4" />
      {post.replyCount}
    </span>
  );
}

/** One post row in the work-item row shape (`ProjectsView`). */
const ForumPostRow = memo(function ForumPostRow({ label, isNew, ...item }: PostItemProps) {
  const { post, onOpen } = item;
  const hasComments = post.replyCount > 0;
  const { images, held } = usePostImages(post.root);
  return (
    // "New" is the dot and the bold title; the row keeps the card's fill.
    <div className="group/post relative">
      <button
        type="button"
        onClick={() => onOpen(post)}
        data-event-id={post.root.id}
        className={cn(
          "flex w-full flex-col px-4 py-3 text-left transition-colors hover:bg-foreground/5 focus:outline-none focus-visible:bg-foreground/5",
          held && "pb-1.5",
        )}
      >
        <span className="flex w-full items-center gap-3">
          <UserAvatar pubkey={post.root.pubkey} className="size-8 shrink-0" fallbackClassName="text-xs" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              {isNew && <NewDot />}
              <span className={cn("truncate text-sm leading-5 text-foreground", isNew ? "font-bold" : "font-semibold")}>
                {post.title}
              </span>
              <PostMarks post={post} />
            </span>
            <span className="block truncate text-xs leading-4 text-muted-foreground">
              {label && <span className="font-medium text-foreground/80">{label} · </span>}
              <DisplayName pubkey={post.root.pubkey} />
              <span title={fullDateTime(post.root.created_at)}> · <TimeAgo timestamp={post.root.created_at} /></span>
              {hasComments && (
                <span title={fullDateTime(post.lastActivityAt)}>
                  {" "}
                  <FormattedMessage
                    id="forumFeed.activeAgo"
                    defaultMessage="· active {time}"
                    values={{ time: shortTimeAgoPhrase(post.lastActivityAt) }}
                  />
                </span>
              )}
            </span>
          </span>
          {/* Room for the actions button, which sits over the row rather than in it. */}
          <span className="flex shrink-0 items-center gap-2 pr-8 touch:pr-10">
            {/* Nothing for a post without comments: a "0" is noise on every new post. */}
            {hasComments && <ParticipantStack pubkeys={post.participants} />}
            {hasComments && <CommentCount post={post} isNew={isNew} />}
          </span>
        </span>
        <ForumTagList tags={post.tags} className="mt-1.5 pl-11" />
        {images.length > 0 && !held && <ForumGallery images={images} />}
      </button>
      <PostItemMenu {...item} className="right-2 top-3 touch:top-1.5" />
      {held && (
        <div className="px-3 pb-1.5 sm:pl-14">
          <HeldMedia kind="image" {...held} />
        </div>
      )}
    </div>
  );
});

/** How many of a poll's choices a card names. */
const CARD_CHOICES = 3;

/** One post as a gallery card, led by its first picture, its poll's choices or its words. */
const ForumPostCard = memo(function ForumPostCard({ label, isNew, ...item }: PostItemProps) {
  const { post, onOpen } = item;
  const { root } = post;
  const { images, held } = usePostImages(root);
  const choices = useMemo(() => pollOf(root)?.options ?? [], [root]);
  const excerpt = useMemo(() => postExcerpt(root.content), [root.content]);
  return (
    <div className="group/post relative flex min-w-0 flex-col overflow-hidden bg-chrome clip-panel">
      {held && (
        <div className="flex h-40 items-center px-2">
          <HeldMedia kind="image" {...held} />
        </div>
      )}
      <button
        type="button"
        onClick={() => onOpen(post)}
        data-event-id={root.id}
        className="flex w-full flex-1 flex-col text-left transition-colors hover:bg-foreground/5 focus:outline-none focus-visible:bg-foreground/5"
      >
        {held ? null : images.length > 0 ? (
          <ForumImageTile image={images[0]} className="h-40 w-full" />
        ) : (
          <span className="block h-40 w-full overflow-hidden bg-foreground/5 px-4 py-3 text-sm text-muted-foreground touch:pr-16">
            {choices.length > 0 ? (
              <span className="flex flex-col gap-1.5">
                {choices.slice(0, CARD_CHOICES).map((choice) => (
                  <span key={choice.id} className="block truncate rounded-md bg-foreground/5 px-2.5 py-1.5">{choice.label}</span>
                ))}
                {choices.length > CARD_CHOICES && <span className="text-xs tabular-nums">+{choices.length - CARD_CHOICES}</span>}
              </span>
            ) : (
              <span className="line-clamp-6 break-words">{excerpt}</span>
            )}
          </span>
        )}
        <span className="flex w-full flex-1 flex-col gap-1.5 px-4 pb-3 pt-2.5">
          <ForumTagList tags={post.tags} />
          <span className="flex items-start gap-1.5 [&>svg]:mt-[0.1875rem] [&>.rounded-full]:mt-[0.4375rem]">
            {isNew && <NewDot />}
            <span className={cn("line-clamp-2 min-w-0 break-words text-sm leading-5 text-foreground", isNew ? "font-bold" : "font-semibold")}>
              {post.title}
            </span>
            <PostMarks post={post} />
          </span>
          <span className="mt-auto flex items-center gap-2 pt-1">
            <UserAvatar pubkey={root.pubkey} className="size-5 shrink-0" fallbackClassName="text-xs" frame={false} />
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {label && <span className="font-medium text-foreground/80">{label} · </span>}
              <DisplayName pubkey={root.pubkey} />
              <span title={fullDateTime(root.created_at)}> · <TimeAgo timestamp={root.created_at} /></span>
            </span>
            {post.replyCount > 0 && <CommentCount post={post} isNew={isNew} />}
          </span>
        </span>
      </button>
      <PostItemMenu {...item} className="right-2 top-2 bg-background/80 hover:bg-background" />
    </div>
  );
});

/** Reddit-style gallery: one whole over a blurred fill, two side by side, three+ as a mosaic. */
function ForumGallery({ images }: { images: readonly ForumImage[] }) {
  const frame = "mt-2 w-full max-w-md aspect-video overflow-hidden rounded-lg sm:ml-11 sm:w-[calc(100%-2.75rem)]";
  if (images.length === 1) {
    return (
      <span className={cn("block", frame)}>
        <ForumImageTile image={images[0]} fit="contain" className="size-full" />
      </span>
    );
  }
  if (images.length === 2) {
    return (
      <span className={cn("grid grid-cols-2 gap-1", frame)}>
        {images.map((image, i) => (
          <ForumImageTile key={i} image={image} className="size-full" />
        ))}
      </span>
    );
  }
  const extra = images.length - 3;
  return (
    <span className={cn("grid grid-cols-3 grid-rows-2 gap-1", frame)}>
      <ForumImageTile image={images[0]} className="col-span-2 row-span-2 size-full" />
      <ForumImageTile image={images[1]} className="size-full" />
      <ForumImageTile image={images[2]} className="size-full" overflow={extra > 0 ? extra : undefined} />
    </span>
  );
}

/** A spoilered image is never fetched — the post page reveals it. */
function ForumImageTile(props: {
  image: ForumImage;
  fit?: "cover" | "contain";
  overflow?: number;
  className?: string;
}) {
  const { image, overflow, className } = props;
  return (
    <span className={cn("relative block overflow-hidden bg-muted", className)}>
      {image.spoiler ? (
        <>
          {image.blurhash && <BlurhashCanvas hash={image.blurhash} className="absolute inset-0" />}
          <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-black/40 text-xs font-medium text-white">
            <EyeOff className="size-3.5" />
            <FormattedMessage id="forumFeed.spoiler" defaultMessage="Spoiler" />
          </span>
        </>
      ) : (
        <ResolvedImage image={image} fit={props.fit ?? "cover"} />
      )}
      {overflow !== undefined && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/60 text-lg font-semibold text-white">
          +{overflow}
        </span>
      )}
    </span>
  );
}

/** Under the media policy and decrypted when encrypted. */
function ResolvedImage({ image, fit }: { image: ForumImage; fit: "cover" | "contain" }) {
  const [loaded, setLoaded] = useState(false);
  const { resolved, onError, failed } = useMediaWithFallback(image);
  if (failed) {
    return (
      <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">
        <ImageOff className="size-5" />
      </span>
    );
  }
  return (
    <>
      {/* Prefer the blurhash (free per frame) over a full-size blur filter. */}
      {image.blurhash && (!loaded || fit === "contain") && (
        <BlurhashCanvas hash={image.blurhash} className={cn("absolute inset-0", loaded && "opacity-50")} />
      )}
      {resolved.status === "ready" && (
        <>
          {fit === "contain" && loaded && !image.blurhash && (
            <img
              src={resolved.src}
              alt=""
              aria-hidden
              draggable={false}
              className="absolute inset-0 size-full scale-110 object-cover opacity-50 blur-2xl"
            />
          )}
          <img
            src={resolved.src}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={onError}
            className={cn(
              "absolute inset-0 size-full transition-opacity",
              fit === "contain" ? "object-contain" : "object-cover",
              loaded ? "opacity-100" : "opacity-0",
            )}
          />
        </>
      )}
    </>
  );
}

/** As many cards across as fit. */
const CARD_GRID = "grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))]";

function PostGroup({
  eyebrow,
  icon: Icon,
  gallery,
  children,
}: {
  eyebrow?: string;
  gallery: boolean;
  icon?: typeof Pin;
  children: ReactNode;
}) {
  return (
    <div>
      {eyebrow && (
        <div className="flex items-center gap-1 px-1 pb-1 text-xs font-medium text-muted-foreground">
          {Icon && <Icon className="size-3 shrink-0" />}
          {eyebrow}
        </div>
      )}
      <div className={gallery ? CARD_GRID : LIST_CARD}>{children}</div>
    </div>
  );
}

/** Forum channel (CORD-03 §2 `view: "forum"`): titled posts as rows over `forumPosts()`. */
export function ForumFeed({
  posts,
  threads = false,
  sort,
  onSortChange,
  layout = "list",
  onLayoutChange,
  isLoading,
  syncing = false,
  hasMore = false,
  isLoadingOlder = false,
  onLoadOlder,
  onOpen,
  isNew,
  labelOf,
  onNewPost,
  viewer,
  canModerate = false,
  onDelete,
  onLock,
  onEdit,
  canEdit,
  banner,
  className,
}: {
  /** Already sorted (`forumPosts`), pinned first. */
  posts: readonly ForumPost[];
  /** Name them threads rather than posts (NIP-29's NIP-7D threads). */
  threads?: boolean;
  sort: ForumSort;
  onSortChange: (sort: ForumSort) => void;
  layout?: ForumLayout;
  /** Set where the reader can pick the layout. */
  onLayoutChange?: (layout: ForumLayout) => void;
  isLoading: boolean;
  /** A background catch-up is running: an empty feed is not yet a verdict. */
  syncing?: boolean;
  hasMore?: boolean;
  isLoadingOlder?: boolean;
  onLoadOlder?: () => Promise<number>;
  onOpen: (post: ForumPost) => void;
  isNew: (post: ForumPost) => boolean;
  labelOf?: (post: ForumPost) => string;
  /** Undefined when the reader may not write. */
  onNewPost?: () => void;
  /** The reader's pubkey: their own posts are theirs to delete. */
  viewer?: string;
  canModerate?: boolean;
  onDelete?: (post: ChatMsg) => void;
  /** Set when the reader may lock posts. */
  onLock?: (post: ChatMsg, locked: boolean) => void;
  onEdit?: (post: ChatMsg) => void;
  /** Whether the reader may change this post's title or tags. */
  canEdit?: (post: ChatMsg) => boolean;
  banner?: ReactNode;
  className?: string;
}) {
  const intl = useIntl();
  const sortTabs = useMemo<readonly PillTab<ForumSort>[]>(() => [
    { id: "active", label: intl.formatMessage(sortLabels.active), icon: Flame },
    { id: "newest", label: intl.formatMessage(sortLabels.newest), icon: Clock },
  ], [intl]);
  // Auto-page older history with a bounded sentinel: a page with no titled post
  // leaves it in view, so unbounded it'd walk a chatty channel's whole history.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadOlderRef = useRef(onLoadOlder);
  loadOlderRef.current = onLoadOlder;
  const autoPagesRef = useRef(0);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || isLoadingOlder || !onLoadOlder) return;
    if (autoPagesRef.current >= MAX_AUTO_PAGES) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      if (autoPagesRef.current >= MAX_AUTO_PAGES) return;
      autoPagesRef.current += 1;
      void loadOlderRef.current?.();
    }, { rootMargin: "200px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, isLoadingOlder, onLoadOlder, posts.length]);
  const loadOlderByHand = () => {
    autoPagesRef.current = 0;
    void onLoadOlder?.();
  };

  const [deleting, setDeleting] = useState<ForumPost | null>(null);
  const requestDelete = useCallback((post: ForumPost) => setDeleting(post), []);
  const deleteFor = (post: ForumPost) =>
    onDelete && (canModerate || post.root.pubkey === viewer) ? requestDelete : undefined;

  const gallery = layout === "gallery";
  const Item = gallery ? ForumPostCard : ForumPostRow;
  const item = (post: ForumPost) => (
    <Item
      key={post.root.id}
      post={post}
      threads={threads}
      isNew={isNew(post)}
      label={labelOf?.(post)}
      onOpen={onOpen}
      onLock={onLock}
      onEdit={canEdit?.(post.root) ? onEdit : undefined}
      onRequestDelete={deleteFor(post)}
    />
  );
  const layoutLabel = gallery
    ? intl.formatMessage({ id: "forumFeed.showList", defaultMessage: "Show as list" })
    : intl.formatMessage({ id: "forumFeed.showGallery", defaultMessage: "Show as gallery" });

  const empty = !isLoading && posts.length === 0;
  const pinned = posts.filter((p) => p.pinned);
  const rest = posts.filter((p) => !p.pinned);

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      {banner}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-stable">
        {/* The timeline's padding: cards meet the composer's edges, starting on the content line. */}
        <div className="w-full pl-3 pr-0 touch:pr-3 pt-3 pb-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <PillTabs tabs={sortTabs} value={sort} onChange={onSortChange} className="w-auto" bare />
            {onLayoutChange && (
              <Button
                variant="ghost"
                size="icon"
                className="size-8 text-muted-foreground hover:text-foreground touch:size-11"
                aria-label={layoutLabel}
                title={layoutLabel}
                onClick={() => onLayoutChange(gallery ? "list" : "gallery")}
              >
                {gallery ? <List className="size-4" /> : <LayoutGrid className="size-4" />}
              </Button>
            )}
            {onNewPost && (
              <Button size="sm" className="ml-auto clip-corner-lg h-8 gap-1.5 touch:h-11" onClick={onNewPost}>
                <Plus className="size-4" />
                {threads
                  ? <FormattedMessage id="forumFeed.newThread" defaultMessage="New thread" />
                  : <FormattedMessage id="forumFeed.newPost" defaultMessage="New post" />}
              </Button>
            )}
          </div>

          {isLoading && gallery ? (
            <div className={CARD_GRID}>
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-60 clip-panel" />)}
            </div>
          ) : isLoading ? (
            <div className={LIST_CARD}>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex items-center gap-3 p-3">
                  <Skeleton className="size-8 rounded-full" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-2/3" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                  <Skeleton className="h-3 w-6" />
                </div>
              ))}
            </div>
          ) : empty ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
              <div className="flex size-14 items-center justify-center clip-corner-lg bg-primary/10 text-primary">
                {syncing ? <Loader2 className="size-6 animate-spin" /> : <MessageSquareText className="size-6" />}
              </div>
              <p className="font-medium">{syncing
                ? <FormattedMessage id="forumFeed.catchingUp" defaultMessage="Catching up" />
                : threads
                  ? <FormattedMessage id="forumFeed.emptyThreads" defaultMessage="No threads yet" />
                  : <FormattedMessage id="forumFeed.empty" defaultMessage="No posts yet" />}</p>
              {onNewPost && !syncing && (
                <Button className="clip-corner-lg gap-1.5" onClick={onNewPost}>
                  <Plus className="size-4" />
                  {threads
                  ? <FormattedMessage id="forumFeed.startFirstThread" defaultMessage="Start the first thread" />
                  : <FormattedMessage id="forumFeed.writeFirst" defaultMessage="Write the first post" />}
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {pinned.length > 0 && (
                <PostGroup gallery={gallery} eyebrow={intl.formatMessage({ id: "forumFeed.pinned", defaultMessage: "Pinned" })} icon={Pin}>
                  {pinned.map(item)}
                </PostGroup>
              )}
              {rest.length > 0 && (
                <PostGroup gallery={gallery} eyebrow={pinned.length > 0 ? threads ? intl.formatMessage({ id: "forumFeed.threads", defaultMessage: "Threads" }) : intl.formatMessage({ id: "forumFeed.posts", defaultMessage: "Posts" }) : undefined}>
                  {rest.map(item)}
                </PostGroup>
              )}
              {hasMore && onLoadOlder && (
                <div ref={sentinelRef} className="flex justify-center py-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1.5 text-muted-foreground"
                    disabled={isLoadingOlder}
                    onClick={loadOlderByHand}
                  >
                    {isLoadingOlder ? <Loader2 className="size-4 animate-spin" /> : <ChevronDown className="size-4" />}
                    {isLoadingOlder
                      ? threads
                        ? <FormattedMessage id="forumFeed.loadingOlderThreads" defaultMessage="Loading older threads" />
                        : <FormattedMessage id="forumFeed.loadingOlder" defaultMessage="Loading older posts" />
                      : threads
                        ? <FormattedMessage id="forumFeed.loadOlderThreads" defaultMessage="Load older threads" />
                        : <FormattedMessage id="forumFeed.loadOlder" defaultMessage="Load older posts" />}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage id="forumFeed.deleteDialog.title" defaultMessage="Delete “{title}”?" values={{ title: deleting?.title ?? "" }} />
            </AlertDialogTitle>
            <AlertDialogDescription>
              <FormattedMessage
                id="threadPanel.deleteDialog.description"
                defaultMessage="This can't be undone. Relays and clients that already have it may keep their copy."
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <FormattedMessage {...common.cancel} />
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (deleting) onDelete?.(deleting.root);
                setDeleting(null);
              }}
            >
              <FormattedMessage {...common.delete} />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
