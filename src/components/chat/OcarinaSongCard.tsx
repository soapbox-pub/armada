import { Play, Square, Triangle } from "lucide-react";
import { useMemo } from "react";

import type { ReactNode } from "react";

import { ProfilePreviewCard } from "@/components/chat/ProfilePreviewCard";
import { useAuthor } from "@/hooks/useAuthor";
import { useOcarinaPlayback } from "@/hooks/useOcarinaPlayback";
import { dittoNip19Url } from "@/lib/dittoUrl";
import { getDisplayName } from "@/lib/getDisplayName";
import { bendMark, parseSong, STEPS, type SongLink, type SongNote, type SongPost, type Step } from "@/lib/ocarinaSong";
import { tryNeventEncode } from "@/lib/safeNip19";
import { cn } from "@/lib/utils";
import { FormattedMessage, useIntl } from "@/i18n";

import type { NostrRumor } from "@/lib/nostrRumor";

/**
 * An ocarina song (kind 1853): a play button, its name, what it was made of,
 * and its staff. Ported from Ditto's EmbeddedOcarinaSongCard.
 */
export function OcarinaSongCard({ event }: { event: NostrRumor }) {
  const song = useMemo(() => parseSong(event), [event]);
  if (!song) {
    return (
      <p className="text-sm text-muted-foreground">
        <FormattedMessage id="ocarinaSong.unreadable" defaultMessage="An ocarina song that can't be read" />
      </p>
    );
  }
  return <OcarinaSongBody song={song} />;
}

function OcarinaSongBody({ song }: { song: SongPost }) {
  const playback = useOcarinaPlayback();
  const { playing, heard } = playback;

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-3 min-w-0">
        <SongPlayButton song={song} playback={playback} />
        {(song.title || song.link) && (
          <div className="min-w-0 flex-1">
            {song.title && <p className="truncate text-sm font-semibold leading-snug">{song.title}</p>}
            {song.link && <SongMadeOf link={song.link} className="truncate text-xs text-muted-foreground" />}
          </div>
        )}
      </div>
      <OcarinaStaff notes={song.notes} current={playing ? heard - 1 : null} className="mt-2 h-20" />
    </div>
  );
}

/** Plays or stops a song; Enter/Space stay on the button so the card around it isn't activated. */
function SongPlayButton({ song, playback }: { song: SongPost; playback: ReturnType<typeof useOcarinaPlayback> }) {
  const intl = useIntl();
  const { play, stop, playing } = playback;

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        if (playing) stop();
        else play(song);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") e.stopPropagation();
      }}
      aria-label={playing
        ? intl.formatMessage({ id: "ocarinaSong.stop", defaultMessage: "Stop" })
        : intl.formatMessage({ id: "ocarinaSong.play", defaultMessage: "Play" })}
      className="flex size-9 touch:size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-safe:active:scale-95"
    >
      {playing
        ? <Square className="size-3.5 fill-current" />
        : <Play className="ml-0.5 size-4 fill-current" />}
    </button>
  );
}

/** Which word says what a kind of event is, for "made of …". */
function kindKey(kind: number | undefined): string {
  switch (kind) {
    case 0: return "profile";
    case 1: return "note";
    case 20: return "photo";
    case 777: return "spell";
    case 1111: return "comment";
    case 1853: return "song";
    case 3367: return "colors";
    case 30023: return "article";
    default: return "other";
  }
}

/** What a song was made of, linked, and whose that was, credited. */
function SongMadeOf({ link, className }: { link: SongLink; className?: string }) {
  const author = useAuthor(link.pubkey);
  const nevent = tryNeventEncode({ id: link.id, author: link.pubkey, kind: link.kind, relays: link.relay ? [link.relay] : undefined });
  const kind = kindKey(link.kind);

  const source = (chunks: ReactNode[]) => nevent
    ? (
      <a
        href={dittoNip19Url(nevent)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="text-foreground hover:underline"
      >
        {chunks}
      </a>
    )
    : <>{chunks}</>;

  if (!link.pubkey) {
    return (
      <p className={className}>
        <FormattedMessage
          id="ocarinaSong.madeOfAnon"
          defaultMessage="Made of <source>{kind, select, profile {a profile} note {a post} photo {a photo} spell {a spell} comment {a comment} song {a song} colors {a color moment} article {an article} other {a post}}</source>"
          values={{ kind, source }}
        />
      </p>
    );
  }

  const pubkey = link.pubkey;
  const name = getDisplayName(author.data?.metadata, pubkey);
  return (
    <p className={className}>
      <FormattedMessage
        id="ocarinaSong.madeOf"
        defaultMessage="Made of <source>{kind, select, profile {a profile} note {a post} photo {a photo} spell {a spell} comment {a comment} song {a song} colors {a color moment} article {an article} other {a post}}</source> by <who>{name}</who>"
        values={{
          kind,
          name,
          source,
          who: (chunks: ReactNode[]) => (
            <ProfilePreviewCard pubkey={pubkey}>
              <button type="button" onClick={(e) => e.stopPropagation()} className="text-foreground hover:underline">
                {chunks}
              </button>
            </ProfilePreviewCard>
          ),
        }}
      />
    </p>
  );
}

/** A song on the games' five-line staff: the A button on the bottom line, C-up on top. */
function OcarinaStaff({ notes, current = null, className }: { notes: SongNote[]; current?: number | null; className?: string }) {
  const small = notes.length > 10;

  return (
    <div className={cn("relative h-32", className)} aria-hidden>
      {STEPS.map((step) => (
        <div key={step} className="absolute inset-x-0 h-px bg-rose-500/50" style={{ top: lineTop(step) }} />
      ))}
      <div className="absolute inset-0 flex px-2">
        {notes.map((note, i) => (
          <div key={i} className="relative min-w-0 flex-1">
            <StaffNote note={note} current={i === current} small={small} />
          </div>
        ))}
      </div>
    </div>
  );
}

function lineTop(step: Step): string {
  return `${10 + (4 - step) * 20}%`;
}

/** Down, right, left, up: the C buttons for holes one to four. */
const ARROW_ROTATION = ["", "rotate-180", "rotate-90", "-rotate-90", ""] as const;

function StaffNote({ note, current, small }: { note: SongNote; current: boolean; small: boolean }) {
  return (
    <div
      className={cn(
        "absolute left-1/2 -translate-x-1/2 -translate-y-1/2 motion-safe:transition-transform motion-safe:duration-200",
        current && "scale-125",
      )}
      style={{ top: lineTop(note.step) }}
    >
      <div
        className={cn(
          "flex items-center justify-center rounded-full shadow-sm",
          small ? "size-5" : "size-7",
          note.step === 0 ? "bg-blue-600 text-white" : "bg-yellow-400 text-yellow-950",
        )}
      >
        {note.step === 0
          ? <span className={cn("font-bold", small ? "text-3xs" : "text-xs")}>A</span>
          : <Triangle className={cn("fill-current", small ? "size-2.5" : "size-3", ARROW_ROTATION[note.step])} />}
      </div>
      {note.bend !== 0 && (
        <span className="absolute -right-2.5 -top-2 text-xs font-bold text-rose-500">{bendMark(note.bend)}</span>
      )}
    </div>
  );
}
