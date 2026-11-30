import { Track } from '../models/track.model';
import { LyricLine } from './lrc';

/** A round of "N'oubliez pas les paroles": the music stops right before `lines[index]`. */
export interface LyricsChallenge {
  track: Track;
  lines: LyricLine[];
  /** The line to find. */
  index: number;
  /** The extract starts a few lines before, so the player gets into the song. */
  start: number;
  /** …and stops when the line to find begins. */
  stop: number;
}

/** One word of the expected line, and whether the player found it. */
export interface WordResult {
  word: string;
  found: boolean;
}

export interface LineScore {
  words: WordResult[];
  found: number;
  total: number;
  points: number;
  perfect: boolean;
}

/** Lines heard before the one to find. */
export const CONTEXT_LINES = 2;
/** A line needs a few words to be worth guessing. */
export const MIN_WORDS = 3;
export const MAX_POINTS = 100;
/** Points of an almost perfect line: the last word is what makes the difference. */
export const PARTIAL_POINTS = 70;

/** Words of a line, without case, accents or punctuation: "J'ai dit : Ça va !" -> ["j", "ai", "dit", "ca", "va"]. */
export function normalizeWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * Draws the line to find among the lines with enough words that follow
 * at least `CONTEXT_LINES` lines; null if the lyrics have none.
 */
export function pickChallenge(track: Track, lines: readonly LyricLine[], random: () => number = Math.random): LyricsChallenge | null {
  const candidates: number[] = [];
  for (let i = CONTEXT_LINES; i < lines.length; i++) {
    const heard = lines.slice(i - CONTEXT_LINES, i);
    if (normalizeWords(lines[i].text).length < MIN_WORDS) continue;
    if (heard.some((line) => !line.text.trim())) continue;
    if (lines[i].time - heard[0].time < 3) continue;
    candidates.push(i);
  }
  if (!candidates.length) return null;
  const index = candidates[Math.floor(random() * candidates.length)];
  return {
    track,
    lines: [...lines],
    index,
    // A second of music before the first context line.
    start: Math.max(0, lines[index - CONTEXT_LINES].time - 1),
    stop: lines[index].time,
  };
}

/**
 * Compares the typed line to the expected one, word by word and in any order
 * (a word typed once counts once). Only a full line gets all the points.
 */
export function scoreLine(expected: string, typed: string): LineScore {
  const left = new Map<string, number>();
  for (const word of normalizeWords(typed)) left.set(word, (left.get(word) ?? 0) + 1);

  // The words are shown as written in the lyrics, matched on their normalised form.
  const words: WordResult[] = expected
    .split(/\s+/)
    .filter((raw) => normalizeWords(raw).length)
    .map((raw) => {
      const parts = normalizeWords(raw);
      const found = parts.every((part) => (left.get(part) ?? 0) > 0);
      if (found) for (const part of parts) left.set(part, left.get(part)! - 1);
      return { word: raw, found };
    });

  const found = words.filter((word) => word.found).length;
  const total = words.length;
  const perfect = total > 0 && found === total;
  return {
    words,
    found,
    total,
    perfect,
    points: perfect ? MAX_POINTS : total ? Math.round((found / total) * PARTIAL_POINTS) : 0,
  };
}
