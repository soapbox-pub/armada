import type { NostrRumor } from '@/lib/nostrRumor';

/**
 * Ocarina songs (kind 1853, see NIP.md): a short melody for a five-hole
 * ocarina, stored as `note` tags. The format, and the way any event is read
 * into a song, follow oota (https://oota.app), so a post makes the same song
 * there and here.
 */

/** Numbered for 1853, the year Giuseppe Donati made the first modern ocarina. */
export const OCARINA_SONG_KIND = 1853;

/**
 * The five holes, lowest to highest: the games' A button, then C-down,
 * C-right, C-left and C-up. Also their staff lines, bottom to top.
 */
export type Step = 0 | 1 | 2 | 3 | 4;
export const STEPS: readonly Step[] = [0, 1, 2, 3, 4];

/** A bend in semitones, up to three either way: B4 under the low hole, F6 over the high one. */
export type Bend = -3 | -2 | -1 | 0 | 1 | 2 | 3;
const MAX_BEND = 3;

export interface SongNote {
  step: Step;
  /** Length in beats: one of BEAT_VALUES. */
  beats: number;
  bend: Bend;
}

/** The event a song was made of, and whose it was. */
export interface SongLink {
  id: string;
  relay?: string;
  pubkey?: string;
  kind?: number;
  /** `<kind>:<pubkey>:<d>`, when it's addressable. */
  address?: string;
}

export interface Song {
  notes: SongNote[];
  bpm: number;
  title?: string;
  link?: SongLink;
}

export interface SongPost extends Song {
  event: NostrRumor;
}

export const BEAT_VALUES = [0.5, 1, 1.5, 2, 3, 4] as const;
const MIN_NOTES = 3;
const MAX_NOTES = 16;
const MIN_BPM = 40;
const MAX_BPM = 220;
const DEFAULT_BPM = 100;
const TITLE_MAX = 40;

/**
 * Text as it's safe to name a song by: no controls, no invisible or
 * direction-flipping marks (which could make a title read as something it
 * isn't), no private-use characters or halves of a surrogate pair, and runs of
 * space as one. The joiner that holds an emoji sequence together stays.
 */
export function cleanText(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text.replace(/(?!‍)[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Text as the characters a reader sees: emoji sequences and accented letters whole. */
export function graphemes(text: string): string[] {
  if (typeof Intl.Segmenter === 'function') {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), ({ segment }) => segment);
  }
  return Array.from(text);
}

/** At most `max` UTF-16 units of text, cut between characters, never through one. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let kept = '';
  for (const character of graphemes(text)) {
    if (kept.length + character.length > max) break;
    kept += character;
  }
  return kept;
}

/**
 * An event's tags with any that aren't all strings left out. Events come from
 * anyone, and one malformed tag shouldn't break a feed or a song.
 */
function stringTags(event: NostrRumor): string[][] {
  if (!Array.isArray(event.tags)) return [];
  return event.tags.filter((tag): tag is string[] => Array.isArray(tag) && tag.every((value) => typeof value === 'string'));
}

/** The five holes as MIDI notes: D5 F5 A5 B5 D6. */
const HOLES = [74, 77, 81, 83, 86] as const;

export function noteMidi(note: Pick<SongNote, 'step' | 'bend'>): number {
  return HOLES[note.step] + note.bend;
}

/** A bend as it's written: a sharp or a flat for each semitone. */
export function bendMark(bend: Bend): string {
  return (bend > 0 ? '♯' : '♭').repeat(Math.abs(bend));
}

/**
 * A pitch as the five holes write it: the hole that needs the least bending,
 * and of two that need the same, the lower one bent up. Null outside B4 to F6.
 */
function spell(midi: number): Pick<SongNote, 'step' | 'bend'> | null {
  for (let by = 0; by <= MAX_BEND; by++) {
    for (const bend of [by, -by] as Bend[]) {
      const step = STEPS.find((hole) => noteMidi({ step: hole, bend }) === midi);
      if (step !== undefined) return { step, bend };
    }
  }
  return null;
}

/** Parse and validate a song event. Returns null for anything malformed. */
export function parseSong(event: NostrRumor): SongPost | null {
  if (event.kind !== OCARINA_SONG_KIND) return null;
  const tags = stringTags(event);

  const notes: SongNote[] = [];
  for (const [name, midi, beats] of tags) {
    if (name !== 'note') continue;
    const fingered = String(Number(midi)) === midi ? spell(Number(midi)) : null;
    const length = BEAT_VALUES.find((value) => String(value) === beats);
    if (!fingered || length === undefined) return null;
    notes.push({ ...fingered, beats: length });
  }
  if (notes.length < MIN_NOTES || notes.length > MAX_NOTES) return null;

  const bpmTag = Number(tags.find(([name]) => name === 'bpm')?.[1]);
  const bpm = Number.isFinite(bpmTag) ? Math.min(MAX_BPM, Math.max(MIN_BPM, bpmTag)) : DEFAULT_BPM;

  const title = clip(cleanText(tags.find(([name]) => name === 'title')?.[1]), TITLE_MAX) || undefined;

  const [, id, relay, pubkey] = tags.find(([name, id]) => name === 'e' && /^[0-9a-f]{64}$/.test(id ?? '')) ?? [];
  const kindTag = tags.find(([name]) => name === 'k')?.[1] ?? '';
  const kind = /^\d{1,5}$/.test(kindTag) ? Number(kindTag) : undefined;
  const address = tags.find(([name, value]) => name === 'a' && /^\d{1,5}:[0-9a-f]{64}:/.test(value ?? ''))?.[1];
  const link = id
    ? { id, relay: relay?.startsWith('wss://') ? relay : undefined, pubkey: /^[0-9a-f]{64}$/.test(pubkey ?? '') ? pubkey : undefined, kind, address }
    : undefined;

  return { event, notes, bpm, title, link };
}

/** How long a song lasts, in seconds. */
export function songSeconds(song: Pick<Song, 'notes' | 'bpm'>): number {
  return song.notes.reduce((sum, note) => sum + note.beats, 0) * (60 / song.bpm);
}
