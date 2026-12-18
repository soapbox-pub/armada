/**
 * The transfer code, `<nameplate>-<word>-<word>-<word>`, as Vector spells it
 * (`vector-core/src/transfer/code.rs`). The nameplate picks the meeting room and is
 * public; the three BIP-39 words are the secret the two devices prove to each other.
 */

import { wordlist } from "@scure/bip39/wordlists/english.js";

/** Secret words per code: 11 bits each from the BIP-39 English list. */
export const CODE_WORDS = 3;
/** Nameplates run 1..=NAMEPLATE_MAX. Short to type, and only codes in use at once can meet. */
export const NAMEPLATE_MAX = 999;
/**
 * What the QR carries ahead of the code. Plain text, not a link, so no camera app opens
 * it; Vector reads the same prefix, so either app can scan the other's code.
 */
export const QR_PREFIX = "Vector transfer code: ";

/** Words a generated code never uses (Vector's list). A typed code still accepts every word. */
const AVOIDED = new Set([
  "abuse", "accident", "accuse", "acid", "addict", "adult", "affair", "alcohol", "anger",
  "angry", "anxiety", "armed", "arrest", "assault", "asthma", "attack", "awful", "baby", "ball",
  "banana", "battle", "betray", "blade", "blast", "blind", "blood", "blush", "body", "bomb",
  "bone", "bottom", "boy", "bullet", "cannon", "casino", "cherry", "chest", "child", "chronic",
  "cigar", "crash", "crazy", "cream", "crime", "cruel", "damage", "danger", "demise", "despair",
  "destroy", "disease", "disorder", "divorce", "dose", "drink", "dumb", "dutch", "enemy", "evil",
  "execute", "exotic", "expose", "fat", "fatal", "female", "fever", "flush", "fury", "girl",
  "goddess", "gorilla", "gospel", "grief", "guilt", "gun", "hazard", "hip", "hole", "horn",
  "horror", "hurt", "husband", "illegal", "illness", "infant", "inflict", "inhale", "inject",
  "injury", "inmate", "insane", "jealous", "kid", "kiss", "knife", "lady", "latin", "lazy",
  "liar", "load", "lonely", "mad", "maid", "man", "meat", "misery", "monkey", "nasty", "nut",
  "orphan", "panic", "pill", "pistol", "pole", "poverty", "prison", "punch", "ride", "rifle",
  "riot", "romance", "rude", "sad", "sadness", "sausage", "shaft", "shoot", "sick", "siege",
  "skin", "skull", "smoke", "sniff", "squeeze", "suffer", "suspect", "swallow", "swear", "sword",
  "symptom", "tobacco", "toddler", "toilet", "tongue", "tragic", "trap", "trigger", "ugly",
  "useless", "vicious", "virus", "warfare", "weapon", "weird", "wet", "whip", "wife", "wine",
  "wink", "woman", "wreck",
]);
/** Nameplates with a reading of their own. */
const AVOIDED_NAMEPLATES = new Set([14, 69, 88, 420, 666, 911]);

const WORD_INDEX = new Map(wordlist.map((w, i) => [w, i]));

/** Why a typed code was refused, for the caller to word. */
export type CodeError = { kind: "malformed" } | { kind: "word"; word: string };

export interface TransferCode {
  nameplate: number;
  words: readonly number[];
}

/** A uniform draw from `0..n` by rejection, so no value is favoured. */
function uniform(n: number): number {
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}

export function generateCode(): TransferCode {
  const words = Array.from({ length: CODE_WORDS }, () => {
    for (;;) {
      const i = uniform(2048);
      if (!AVOIDED.has(wordlist[i])) return i;
    }
  });
  for (;;) {
    const nameplate = uniform(NAMEPLATE_MAX) + 1;
    if (!AVOIDED_NAMEPLATES.has(nameplate)) return { nameplate, words };
  }
}

function wordIndex(part: string): number | undefined {
  const exact = WORD_INDEX.get(part);
  if (exact !== undefined) return exact;
  if (part.length < 4) return undefined;
  // Four letters are unique in the BIP-39 list, so a cut word still reads back.
  const matches = wordlist.filter((w) => w.startsWith(part));
  return matches.length === 1 ? WORD_INDEX.get(matches[0]) : undefined;
}

/**
 * Read a typed or scanned code. Case and separators are forgiven, and a word may be
 * cut to its first four letters.
 */
export function parseCode(input: string): TransferCode | CodeError {
  const lower = input.trim().toLowerCase();
  const prefix = QR_PREFIX.toLowerCase();
  const body = lower.startsWith(prefix) ? lower.slice(prefix.length) : lower;
  const parts = body.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (parts.length !== CODE_WORDS + 1 || !/^[0-9]+$/.test(parts[0])) return { kind: "malformed" };
  const nameplate = Number(parts[0]);
  if (nameplate < 1 || nameplate > NAMEPLATE_MAX) return { kind: "malformed" };
  const words: number[] = [];
  for (const part of parts.slice(1)) {
    const i = wordIndex(part);
    if (i === undefined) return { kind: "word", word: part };
    words.push(i);
  }
  return { nameplate, words };
}

export function isCodeError(v: TransferCode | CodeError): v is CodeError {
  return "kind" in v;
}

/** Lowercase, full words, `-` joined: what both devices feed the PAKE. */
export function canonicalCode(code: TransferCode): string {
  return [String(code.nameplate), ...code.words.map((w) => wordlist[w])].join("-");
}

/** The QR payload. */
export function codeQr(code: TransferCode): string {
  return QR_PREFIX + canonicalCode(code);
}
